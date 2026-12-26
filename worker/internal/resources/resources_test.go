package resources

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/tozix/giga-vox/worker/internal/config"
)

func TestReadRSSBytesFromPath(t *testing.T) {
	dir := t.TempDir()
	statmPath := filepath.Join(dir, "statm")
	// 100000 resident pages * 4096 = 409600000 bytes
	if err := os.WriteFile(statmPath, []byte("250000 100000 5000 100 0 80000 0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	rss, err := ReadRSSBytesFromPath(statmPath, 4096)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if rss != 409600000 {
		t.Fatalf("rss = %d, want 409600000", rss)
	}
}

func TestAdmissionController(t *testing.T) {
	cfg := &config.Config{
		MaxCPUCores:             2,
		MaxConcurrentJobs:       1,
		OnnxNumThreads:          2,
		FFmpegThreads:           1,
		MaxMemoryMB:             1000,
		MemoryAdmissionLimitPct: 85.0,
	}

	currentRSSMB := 400
	ac := NewAdmissionControllerWithRSS(cfg, func() (int64, error) {
		return int64(currentRSSMB) * 1024 * 1024, nil
	})

	// Unsupported diarization rejected immediately.
	if ok, reason := ac.TryAdmit("t0", true, false); ok || reason != RejectUnsupportedDiarization {
		t.Fatalf("expected RejectUnsupportedDiarization, got ok=%v reason=%q", ok, reason)
	}

	// Normal admission succeeds.
	if ok, reason := ac.TryAdmit("t1", false, false); !ok || reason != RejectNone {
		t.Fatalf("expected admit for t1, got ok=%v reason=%q", ok, reason)
	}
	if ac.ActiveCount() != 1 {
		t.Fatalf("ActiveCount = %d, want 1", ac.ActiveCount())
	}

	// Second concurrent task hits busy limit.
	if ok, reason := ac.TryAdmit("t2", false, false); ok || reason != RejectBusy {
		t.Fatalf("expected RejectBusy, got ok=%v reason=%q", ok, reason)
	}

	ac.Release("t1")
	if ac.ActiveCount() != 0 {
		t.Fatalf("ActiveCount after release = %d, want 0", ac.ActiveCount())
	}

	// Memory pressure >= 85% triggers RejectMemoryLimit.
	currentRSSMB = 860
	if ok, reason := ac.TryAdmit("t3", false, false); ok || reason != RejectMemoryLimit {
		t.Fatalf("expected RejectMemoryLimit at 86%%, got ok=%v reason=%q", ok, reason)
	}

	snap := ac.Snapshot()
	if snap.MemRSSMB != 860 || snap.MemPct != 86.0 || snap.MemTotalMB != 1000 {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}

	// Shutdown gate takes precedence.
	currentRSSMB = 200
	ac.BeginShutdown()
	if ok, reason := ac.TryAdmit("t4", false, false); ok || reason != RejectShuttingDown {
		t.Fatalf("expected RejectShuttingDown, got ok=%v reason=%q", ok, reason)
	}
}
