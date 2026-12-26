package resources

import (
	"fmt"
	"log/slog"
	"math"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/tozix/giga-vox/worker/internal/config"
)

// Snapshot represents current worker resource utilization sent in heartbeats.
type Snapshot struct {
	ActiveJobs        int     `json:"active_jobs"`
	MaxQueue          int     `json:"max_queue"`
	MaxConcurrentJobs int     `json:"max_concurrent_jobs"`
	CPUCores          int     `json:"cpu_cores"`
	OnnxThreads       int     `json:"onnx_threads"`
	FFmpegThreads     int     `json:"ffmpeg_threads"`
	MemTotalMB        int     `json:"mem_total_mb"`
	MemRSSMB          int     `json:"mem_rss_mb"`
	MemPct            float64 `json:"mem_pct"`
	UptimeSec         int64   `json:"uptime_sec"`
}

// RejectReason enumerates typed admission rejection reasons matching Unified Contracts §1.
type RejectReason string

const (
	RejectNone                   RejectReason = ""
	RejectBusy                   RejectReason = "busy"
	RejectMemoryLimit            RejectReason = "memory_limit"
	RejectUnsupportedDiarization RejectReason = "unsupported_diarization"
	RejectShuttingDown           RejectReason = "shutting_down"
)

// ApplyLimits configures Go runtime and ONNX/OpenMP thread/memory bounds before model initialization.
func ApplyLimits(cfg *config.Config, logger *slog.Logger) {
	if logger == nil {
		logger = slog.Default()
	}

	runtime.GOMAXPROCS(cfg.MaxCPUCores)

	softLimitBytes := int64(cfg.MaxMemoryMB) * 1024 * 1024 * 75 / 100
	debug.SetMemoryLimit(softLimitBytes)

	threadsStr := strconv.Itoa(cfg.OnnxNumThreads)
	_ = os.Setenv("OMP_NUM_THREADS", threadsStr)
	_ = os.Setenv("ORT_NUM_THREADS", threadsStr)

	for _, w := range cfg.Warnings {
		logger.Warn("resource configuration adjusted", "warning", w)
	}

	logger.Info("worker resource limits applied",
		"cpu_cores", cfg.MaxCPUCores,
		"gomaxprocs", runtime.GOMAXPROCS(0),
		"max_concurrent_jobs", cfg.MaxConcurrentJobs,
		"onnx_threads", cfg.OnnxNumThreads,
		"ffmpeg_threads", cfg.FFmpegThreads,
		"mem_total_mb", cfg.MaxMemoryMB,
		"go_mem_limit_mb", softLimitBytes/(1024*1024),
		"memory_admission_limit_pct", cfg.MemoryAdmissionLimitPct,
		"max_audio_download_mb", cfg.MaxAudioDownloadMB,
		"max_audio_duration_sec", cfg.MaxAudioDurationSec,
		"task_timeout_sec", cfg.TaskTimeoutSec,
	)
}

// ReadRSSBytes returns the current process resident set size in bytes via /proc/self/statm.
func ReadRSSBytes() (int64, error) {
	return ReadRSSBytesFromPath("/proc/self/statm", os.Getpagesize())
}

// ReadRSSBytesFromPath parses a Linux statm file (fields: size resident shared text lib data dt).
func ReadRSSBytesFromPath(path string, pageSize int) (int64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(data))
	if len(fields) < 2 {
		return 0, fmt.Errorf("unexpected statm format: %q", string(data))
	}
	residentPages, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("parse statm resident pages: %w", err)
	}
	return residentPages * int64(pageSize), nil
}

// AdmissionController coordinates concurrency slots, memory pressure checks, and shutdown gating.
type AdmissionController struct {
	cfg           *config.Config
	sem           chan struct{}
	startedAt     time.Time
	rssReader     func() (int64, error)
	shuttingDown  atomic.Bool

	mu           sync.RWMutex
	runningTasks map[string]struct{}
}

// NewAdmissionController constructs an AdmissionController using cfg bounds.
func NewAdmissionController(cfg *config.Config) *AdmissionController {
	return NewAdmissionControllerWithRSS(cfg, ReadRSSBytes)
}

// NewAdmissionControllerWithRSS allows injecting a custom RSS reader for deterministic unit tests.
func NewAdmissionControllerWithRSS(cfg *config.Config, rssReader func() (int64, error)) *AdmissionController {
	if rssReader == nil {
		rssReader = ReadRSSBytes
	}
	return &AdmissionController{
		cfg:          cfg,
		sem:          make(chan struct{}, cfg.MaxConcurrentJobs),
		startedAt:    time.Now(),
		rssReader:    rssReader,
		runningTasks: make(map[string]struct{}),
	}
}

// BeginShutdown marks the worker as draining so no new tasks are accepted.
func (a *AdmissionController) BeginShutdown() {
	a.shuttingDown.Store(true)
}

// IsShuttingDown reports whether shutdown has been initiated.
func (a *AdmissionController) IsShuttingDown() bool {
	return a.shuttingDown.Load()
}

// TryAdmit attempts to reserve a slot for taskID.
// Returns (true, RejectNone) if admitted, or (false, reason) otherwise.
func (a *AdmissionController) TryAdmit(taskID string, requiresDiarization bool, diarizationAvailable bool) (bool, RejectReason) {
	if a.shuttingDown.Load() {
		return false, RejectShuttingDown
	}
	if requiresDiarization && !diarizationAvailable {
		return false, RejectUnsupportedDiarization
	}

	_, memPct := a.MemoryUsage()
	if memPct >= a.cfg.MemoryAdmissionLimitPct {
		return false, RejectMemoryLimit
	}

	select {
	case a.sem <- struct{}{}:
		a.mu.Lock()
		a.runningTasks[taskID] = struct{}{}
		a.mu.Unlock()
		return true, RejectNone
	default:
		return false, RejectBusy
	}
}

// Release frees the concurrency slot previously acquired for taskID.
func (a *AdmissionController) Release(taskID string) {
	a.mu.Lock()
	_, existed := a.runningTasks[taskID]
	if existed {
		delete(a.runningTasks, taskID)
	}
	a.mu.Unlock()

	if existed {
		<-a.sem
	}
}

// ActiveCount returns the number of currently executing tasks.
func (a *AdmissionController) ActiveCount() int {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return len(a.runningTasks)
}

// RunningTaskIDs returns a snapshot slice of currently executing task IDs.
func (a *AdmissionController) RunningTaskIDs() []string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	ids := make([]string, 0, len(a.runningTasks))
	for id := range a.runningTasks {
		ids = append(ids, id)
	}
	return ids
}

// MemoryUsage returns (rssMB, pctOfLimit). Falls back to runtime.MemStats if statm is unavailable.
func (a *AdmissionController) MemoryUsage() (int, float64) {
	rssBytes, err := a.rssReader()
	if err != nil || rssBytes <= 0 {
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		rssBytes = int64(ms.Sys)
	}
	rssMB := float64(rssBytes) / (1024.0 * 1024.0)
	pct := 0.0
	if a.cfg.MaxMemoryMB > 0 {
		pct = (rssMB / float64(a.cfg.MaxMemoryMB)) * 100.0
	}
	pctRounded := math.Round(pct*10) / 10
	return int(math.Round(rssMB)), pctRounded
}

// Snapshot builds the WorkerResources telemetry object for heartbeats.
func (a *AdmissionController) Snapshot() Snapshot {
	rssMB, memPct := a.MemoryUsage()
	return Snapshot{
		ActiveJobs:        a.ActiveCount(),
		MaxQueue:          a.cfg.MaxConcurrentJobs,
		MaxConcurrentJobs: a.cfg.MaxConcurrentJobs,
		CPUCores:          a.cfg.MaxCPUCores,
		OnnxThreads:       a.cfg.OnnxNumThreads,
		FFmpegThreads:     a.cfg.FFmpegThreads,
		MemTotalMB:        a.cfg.MaxMemoryMB,
		MemRSSMB:          rssMB,
		MemPct:            memPct,
		UptimeSec:         int64(time.Since(a.startedAt).Seconds()),
	}
}
