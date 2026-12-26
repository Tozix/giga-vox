package config

import (
	"bufio"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const WorkerVersion = "2.0.0-go"

var (
	nodeIDPattern = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,128}$`)
	weakTokens    = map[string]struct{}{
		"change_me_node_secret": {},
		"changeme":              {},
		"secret":                {},
		"secret_node_token":     {},
		"password":              {},
		"admin":                 {},
		"default":               {},
	}
)

// Config holds all runtime configuration for the Go worker.
type Config struct {
	MasterWSURL string
	APIPublicURL string
	NodeToken   string // Sensitive: never log
	NodeID      string
	Environment string
	LogLevel    string

	ModelType        string
	ModelsDir        string
	GigaAMV4ModelURL string

	DiarizationEnabled  bool
	VoiceprintEnabled   bool
	VoiceprintDir       string
	VoiceprintThreshold float64

	MaxSegmentSec    float64
	VADThreshold     float32
	VADMinSilenceSec float32
	VADMinSpeechSec  float32

	MaxCPUCores            int
	MaxConcurrentJobs      int
	OnnxNumThreads         int
	OnnxNumThreadsClamped  bool
	OnnxNumThreadsOrig     int
	FFmpegThreads          int
	MaxMemoryMB            int
	MemoryAdmissionLimitPct float64

	MaxAudioDownloadMB      int
	MaxAudioDurationSec     int
	AudioDownloadTimeoutSec int
	TaskTimeoutSec          int
	ShutdownTimeoutSec      int
	HeartbeatIntervalSec    int

	AudioURLAllowPrivate bool
	AudioURLAllowedHosts []string

	// Warnings produced during normalization/clamping (logged on startup).
	Warnings []string
}

// Options allows overriding environment lookups in tests.
type Options struct {
	Getenv   func(string) string
	InDocker func() bool
	Hostname func() (string, error)
}

func defaultInDocker() bool {
	_, err := os.Stat("/.dockerenv")
	return err == nil
}

// Load reads configuration from process environment variables and validates it.
func Load() (*Config, error) {
	return LoadWithOptions(Options{})
}

// LoadWithOptions reads configuration using custom providers (for testing).
func LoadWithOptions(opts Options) (*Config, error) {
	getenv := opts.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	inDocker := opts.InDocker
	if inDocker == nil {
		inDocker = defaultInDocker
	}
	hostnameFn := opts.Hostname
	if hostnameFn == nil {
		hostnameFn = os.Hostname
	}

	env := strings.TrimSpace(getenv("ENVIRONMENT"))
	if env == "" {
		env = strings.TrimSpace(getenv("NODE_ENV"))
	}
	if env == "" {
		env = "development"
	}

	nodeID := strings.TrimSpace(getenv("NODE_ID"))
	if nodeID == "" {
		if h, err := hostnameFn(); err == nil && nodeIDPattern.MatchString(h) {
			nodeID = h
		} else {
			nodeID = "worker-1"
		}
	}

	cfg := &Config{
		MasterWSURL:      strings.TrimSpace(getenv("MASTER_WS_URL")),
		APIPublicURL:     strings.TrimSpace(getenv("API_PUBLIC_URL")),
		NodeToken:        strings.TrimSpace(getenv("NODE_TOKEN")),
		NodeID:           nodeID,
		Environment:      env,
		LogLevel:         getString(getenv, "LOG_LEVEL", "INFO"),
		ModelType:        getString(getenv, "MODEL_TYPE", "v4_rnnt"),
		ModelsDir:        getString(getenv, "MODELS_DIR", "/app/models"),
		GigaAMV4ModelURL: strings.TrimSpace(getenv("GIGAAM_V4_MODEL_URL")),

		DiarizationEnabled: getBool(getenv, "DIARIZATION_ENABLED", false),
		VoiceprintEnabled:  getBool(getenv, "VOICEPRINT_ENABLED", false),
		VoiceprintDir:      getString(getenv, "VOICEPRINT_DIR", "/app/voiceprints"),

		AudioURLAllowPrivate: getBool(getenv, "AUDIO_URL_ALLOW_PRIVATE", false),
		AudioURLAllowedHosts: parseCSVList(getenv("AUDIO_URL_ALLOWED_HOSTS")),
	}

	if cfg.MasterWSURL == "" {
		cfg.MasterWSURL = "ws://localhost:3000/ws/node"
	}

	var err error
	vpRaw := strings.TrimSpace(getenv("VOICEPRINT_THRESHOLD"))
	if vpRaw == "" {
		vpRaw = strings.TrimSpace(getenv("VOICEPRINT_MATCH_THRESHOLD"))
	}
	if cfg.VoiceprintThreshold, err = parseFloatDefault(vpRaw, 0.55, "VOICEPRINT_THRESHOLD"); err != nil {
		return nil, err
	}

	if cfg.MaxSegmentSec, err = getFloat(getenv, "MAX_SEGMENT_SEC", 25.0); err != nil {
		return nil, err
	}
	var vadThr, vadSil, vadSp float64
	if vadThr, err = getFloat(getenv, "VAD_THRESHOLD", 0.5); err != nil {
		return nil, err
	}
	if vadSil, err = getFloat(getenv, "VAD_MIN_SILENCE_SEC", 0.35); err != nil {
		return nil, err
	}
	if vadSp, err = getFloat(getenv, "VAD_MIN_SPEECH_SEC", 0.25); err != nil {
		return nil, err
	}
	cfg.VADThreshold = float32(vadThr)
	cfg.VADMinSilenceSec = float32(vadSil)
	cfg.VADMinSpeechSec = float32(vadSp)

	if cfg.MaxCPUCores, err = getInt(getenv, "WORKER_MAX_CPU_CORES", 2); err != nil {
		return nil, err
	}
	if cfg.MaxConcurrentJobs, err = getInt(getenv, "MAX_CONCURRENT_JOBS", 1); err != nil {
		return nil, err
	}
	if cfg.OnnxNumThreads, err = getInt(getenv, "ONNX_NUM_THREADS", 0); err != nil {
		return nil, err
	}
	if cfg.FFmpegThreads, err = getInt(getenv, "FFMPEG_THREADS", 1); err != nil {
		return nil, err
	}
	if cfg.MaxMemoryMB, err = getInt(getenv, "WORKER_MAX_MEMORY_MB", 1536); err != nil {
		return nil, err
	}
	if cfg.MemoryAdmissionLimitPct, err = getFloat(getenv, "MEMORY_ADMISSION_LIMIT_PCT", 85.0); err != nil {
		return nil, err
	}

	if cfg.MaxAudioDownloadMB, err = getInt(getenv, "MAX_AUDIO_DOWNLOAD_MB", 200); err != nil {
		return nil, err
	}
	if cfg.MaxAudioDurationSec, err = getInt(getenv, "MAX_AUDIO_DURATION_SEC", 7200); err != nil {
		return nil, err
	}
	if cfg.AudioDownloadTimeoutSec, err = getInt(getenv, "AUDIO_DOWNLOAD_TIMEOUT_SEC", 120); err != nil {
		return nil, err
	}
	if cfg.TaskTimeoutSec, err = getInt(getenv, "TASK_TIMEOUT_SEC", 1800); err != nil {
		return nil, err
	}
	if cfg.ShutdownTimeoutSec, err = getInt(getenv, "SHUTDOWN_TIMEOUT_SEC", 30); err != nil {
		return nil, err
	}
	if cfg.HeartbeatIntervalSec, err = getInt(getenv, "HEARTBEAT_INTERVAL_SEC", 15); err != nil {
		return nil, err
	}

	if err := cfg.Validate(inDocker()); err != nil {
		return nil, err
	}

	return cfg, nil
}

// Validate checks bounds, calculates derived thread counts, and enforces fail-fast security rules.
func (c *Config) Validate(inDocker bool) error {
	if !nodeIDPattern.MatchString(c.NodeID) {
		return fmt.Errorf("invalid NODE_ID %q: must match ^[a-zA-Z0-9._-]{1,128}$", c.NodeID)
	}

	if _, err := c.NormalizedWSURL(); err != nil {
		return fmt.Errorf("invalid MASTER_WS_URL: %w", err)
	}

	if c.IsProduction(inDocker) {
		if err := ValidateNodeToken(c.NodeToken); err != nil {
			return err
		}
	}

	if c.MaxCPUCores < 1 {
		return fmt.Errorf("WORKER_MAX_CPU_CORES must be >= 1, got %d", c.MaxCPUCores)
	}
	if c.MaxConcurrentJobs < 1 {
		return fmt.Errorf("MAX_CONCURRENT_JOBS must be >= 1, got %d", c.MaxConcurrentJobs)
	}
	if c.OnnxNumThreads < 0 {
		return fmt.Errorf("ONNX_NUM_THREADS must be >= 0, got %d", c.OnnxNumThreads)
	}
	if c.FFmpegThreads < 1 {
		return fmt.Errorf("FFMPEG_THREADS must be >= 1, got %d", c.FFmpegThreads)
	}
	if c.FFmpegThreads > c.MaxCPUCores {
		c.Warnings = append(c.Warnings, fmt.Sprintf(
			"FFMPEG_THREADS (%d) exceeds WORKER_MAX_CPU_CORES (%d); clamping to %d",
			c.FFmpegThreads, c.MaxCPUCores, c.MaxCPUCores,
		))
		c.FFmpegThreads = c.MaxCPUCores
	}

	autoThreads := max(1, c.MaxCPUCores/c.MaxConcurrentJobs)
	c.OnnxNumThreadsOrig = c.OnnxNumThreads
	if c.OnnxNumThreads == 0 {
		c.OnnxNumThreads = autoThreads
	} else if c.MaxConcurrentJobs*c.OnnxNumThreads > c.MaxCPUCores {
		c.OnnxNumThreadsClamped = true
		c.Warnings = append(c.Warnings, fmt.Sprintf(
			"MAX_CONCURRENT_JOBS (%d) * ONNX_NUM_THREADS (%d) > WORKER_MAX_CPU_CORES (%d); clamping ONNX_NUM_THREADS to %d",
			c.MaxConcurrentJobs, c.OnnxNumThreads, c.MaxCPUCores, autoThreads,
		))
		c.OnnxNumThreads = autoThreads
	}

	if c.MaxMemoryMB < 256 {
		return fmt.Errorf("WORKER_MAX_MEMORY_MB must be >= 256, got %d", c.MaxMemoryMB)
	}
	if c.MemoryAdmissionLimitPct <= 0 || c.MemoryAdmissionLimitPct > 100 {
		return fmt.Errorf("MEMORY_ADMISSION_LIMIT_PCT must be in (0, 100], got %.2f", c.MemoryAdmissionLimitPct)
	}
	if c.MaxSegmentSec < 5 || c.MaxSegmentSec > 60 {
		return fmt.Errorf("MAX_SEGMENT_SEC must be in [5, 60], got %.2f", c.MaxSegmentSec)
	}
	if c.VADThreshold <= 0 || c.VADThreshold >= 1 {
		return fmt.Errorf("VAD_THRESHOLD must be in (0, 1), got %.3f", c.VADThreshold)
	}
	if c.VADMinSilenceSec <= 0 {
		return fmt.Errorf("VAD_MIN_SILENCE_SEC must be > 0, got %.3f", c.VADMinSilenceSec)
	}
	if c.VADMinSpeechSec <= 0 {
		return fmt.Errorf("VAD_MIN_SPEECH_SEC must be > 0, got %.3f", c.VADMinSpeechSec)
	}
	if c.VoiceprintThreshold <= 0 || c.VoiceprintThreshold > 1 {
		return fmt.Errorf("VOICEPRINT_THRESHOLD must be in (0, 1], got %.3f", c.VoiceprintThreshold)
	}
	if c.MaxAudioDownloadMB < 1 {
		return fmt.Errorf("MAX_AUDIO_DOWNLOAD_MB must be >= 1, got %d", c.MaxAudioDownloadMB)
	}
	if c.MaxAudioDurationSec < 1 {
		return fmt.Errorf("MAX_AUDIO_DURATION_SEC must be >= 1, got %d", c.MaxAudioDurationSec)
	}
	if c.AudioDownloadTimeoutSec < 1 {
		return fmt.Errorf("AUDIO_DOWNLOAD_TIMEOUT_SEC must be >= 1, got %d", c.AudioDownloadTimeoutSec)
	}
	if c.TaskTimeoutSec < 1 {
		return fmt.Errorf("TASK_TIMEOUT_SEC must be >= 1, got %d", c.TaskTimeoutSec)
	}
	if c.ShutdownTimeoutSec < 1 {
		return fmt.Errorf("SHUTDOWN_TIMEOUT_SEC must be >= 1, got %d", c.ShutdownTimeoutSec)
	}
	if c.HeartbeatIntervalSec < 1 {
		return fmt.Errorf("HEARTBEAT_INTERVAL_SEC must be >= 1, got %d", c.HeartbeatIntervalSec)
	}

	return nil
}

// IsProduction returns true when running in production or inside Docker.
func (c *Config) IsProduction(inDocker bool) bool {
	if inDocker {
		return true
	}
	env := strings.ToLower(strings.TrimSpace(c.Environment))
	return env == "production" || env == "prod"
}

// ValidateNodeToken ensures NODE_TOKEN is strong enough for production/Docker use.
func ValidateNodeToken(token string) error {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return errors.New("NODE_TOKEN is required in production/Docker environment")
	}
	if len(trimmed) < 24 {
		return fmt.Errorf("NODE_TOKEN must be at least 24 characters in production/Docker (got %d)", len(trimmed))
	}
	if _, weak := weakTokens[strings.ToLower(trimmed)]; weak {
		return errors.New("NODE_TOKEN must not use a default/placeholder value in production/Docker")
	}
	return nil
}

// NormalizedWSURL returns the normalized ws:// or wss:// WebSocket URL pointing to /ws/node.
func (c *Config) NormalizedWSURL() (string, error) {
	raw := strings.TrimSpace(c.MasterWSURL)
	if raw == "" {
		return "", errors.New("empty URL")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
	if u.Host == "" {
		return "", errors.New("missing host")
	}
	if u.Path == "" || u.Path == "/" {
		u.Path = "/ws/node"
	}
	return u.String(), nil
}

// MasterHosts extracts lowercase hostnames (without port) from MASTER_WS_URL and API_PUBLIC_URL.
func (c *Config) MasterHosts() []string {
	seen := make(map[string]struct{})
	var hosts []string
	for _, raw := range []string{c.MasterWSURL, c.APIPublicURL} {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" {
			continue
		}
		h := strings.ToLower(u.Hostname())
		if _, ok := seen[h]; !ok {
			seen[h] = struct{}{}
			hosts = append(hosts, h)
		}
	}
	return hosts
}

// Durations returns typed helper durations.
func (c *Config) AudioDownloadTimeout() time.Duration {
	return time.Duration(c.AudioDownloadTimeoutSec) * time.Second
}

func (c *Config) TaskTimeout() time.Duration {
	return time.Duration(c.TaskTimeoutSec) * time.Second
}

func (c *Config) ShutdownTimeout() time.Duration {
	return time.Duration(c.ShutdownTimeoutSec) * time.Second
}

func (c *Config) HeartbeatInterval() time.Duration {
	return time.Duration(c.HeartbeatIntervalSec) * time.Second
}

func (c *Config) MaxAudioDownloadBytes() int64 {
	return int64(c.MaxAudioDownloadMB) * 1024 * 1024
}

// ParseSlogLevel maps LOG_LEVEL string to slog.Level.
func (c *Config) ParseSlogLevel() slog.Level {
	switch strings.ToUpper(strings.TrimSpace(c.LogLevel)) {
	case "DEBUG":
		return slog.LevelDebug
	case "WARN", "WARNING":
		return slog.LevelWarn
	case "ERROR":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// NewLogger creates a structured slog.Logger configured by LOG_LEVEL.
func (c *Config) NewLogger() *slog.Logger {
	handler := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: c.ParseSlogLevel(),
	})
	return slog.New(handler)
}

// LoadDotEnv loads KEY=VALUE pairs from a .env file without overriding existing env vars.
func LoadDotEnv(path string) error {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key := strings.TrimSpace(k)
		if key == "" {
			continue
		}
		if _, exists := os.LookupEnv(key); exists {
			continue
		}
		val := strings.TrimSpace(v)
		if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
			val = val[1 : len(val)-1]
		}
		_ = os.Setenv(key, val)
	}
	return scanner.Err()
}

func getString(getenv func(string) string, key, def string) string {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return def
	}
	return v
}

func getBool(getenv func(string) string, key string, def bool) bool {
	v := strings.TrimSpace(strings.ToLower(getenv(key)))
	if v == "" {
		return def
	}
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

func getInt(getenv func(string) string, key string, def int) (int, error) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, fmt.Errorf("invalid integer for %s=%q: %w", key, v, err)
	}
	return n, nil
}

func getFloat(getenv func(string) string, key string, def float64) (float64, error) {
	return parseFloatDefault(strings.TrimSpace(getenv(key)), def, key)
}

func parseFloatDefault(v string, def float64, key string) (float64, error) {
	if v == "" {
		return def, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid float for %s=%q: %w", key, v, err)
	}
	return f, nil
}

func parseCSVList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		h := strings.ToLower(strings.TrimSpace(p))
		if h != "" {
			out = append(out, h)
		}
	}
	return out
}
