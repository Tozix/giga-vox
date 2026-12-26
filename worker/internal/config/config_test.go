package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func mapEnv(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadDefaultsDev(t *testing.T) {
	cfg, err := LoadWithOptions(Options{
		Getenv:   mapEnv(map[string]string{}),
		InDocker: func() bool { return false },
		Hostname: func() (string, error) { return "test-host-1", nil },
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.NodeID != "test-host-1" {
		t.Errorf("NodeID = %q, want test-host-1", cfg.NodeID)
	}
	if cfg.ModelType != "v4_rnnt" {
		t.Errorf("ModelType = %q, want v4_rnnt", cfg.ModelType)
	}
	if cfg.DiarizationEnabled {
		t.Errorf("DiarizationEnabled = true, want false")
	}
	if cfg.MaxCPUCores != 2 || cfg.MaxConcurrentJobs != 1 || cfg.OnnxNumThreads != 2 {
		t.Errorf("unexpected CPU/thread defaults: cores=%d jobs=%d onnx=%d", cfg.MaxCPUCores, cfg.MaxConcurrentJobs, cfg.OnnxNumThreads)
	}
	if cfg.MaxMemoryMB != 1536 || cfg.MemoryAdmissionLimitPct != 85 {
		t.Errorf("unexpected memory defaults: maxMB=%d limitPct=%.1f", cfg.MaxMemoryMB, cfg.MemoryAdmissionLimitPct)
	}
}

func TestFailFastNodeTokenInProdAndDocker(t *testing.T) {
	cases := []struct {
		name     string
		env      map[string]string
		inDocker bool
		wantErr  bool
	}{
		{
			name:    "prod empty token fails",
			env:     map[string]string{"ENVIRONMENT": "production", "NODE_TOKEN": ""},
			wantErr: true,
		},
		{
			name:    "NODE_ENV production short token (<24) fails",
			env:     map[string]string{"NODE_ENV": "production", "NODE_TOKEN": "token_with_20_chars!"},
			wantErr: true,
		},
		{
			name:    "prod placeholder change_me_node_secret fails",
			env:     map[string]string{"ENVIRONMENT": "production", "NODE_TOKEN": "change_me_node_secret"},
			wantErr: true,
		},
		{
			name:    "prod placeholder changeme fails",
			env:     map[string]string{"ENVIRONMENT": "production", "NODE_TOKEN": "changeme"},
			wantErr: true,
		},
		{
			name:     "docker without ENVIRONMENT requires strong token",
			env:      map[string]string{"NODE_TOKEN": "short"},
			inDocker: true,
			wantErr:  true,
		},
		{
			name:     "docker with strong token passes",
			env:      map[string]string{"NODE_TOKEN": "super_strong_production_token_42"},
			inDocker: true,
			wantErr:  false,
		},
		{
			name:     "dev outside docker allows empty token",
			env:      map[string]string{"ENVIRONMENT": "development", "NODE_TOKEN": ""},
			inDocker: false,
			wantErr:  false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadWithOptions(Options{
				Getenv:   mapEnv(tc.env),
				InDocker: func() bool { return tc.inDocker },
				Hostname: func() (string, error) { return "node-1", nil },
			})
			if tc.wantErr && err == nil {
				t.Fatalf("expected error, got nil")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestOnnxNumThreadsAutoAndClamp(t *testing.T) {
	// Auto calculation: floor(5 / 2) = 2
	cfg, err := LoadWithOptions(Options{
		Getenv: mapEnv(map[string]string{
			"WORKER_MAX_CPU_CORES": "5",
			"MAX_CONCURRENT_JOBS":  "2",
			"ONNX_NUM_THREADS":     "0",
		}),
		InDocker: func() bool { return false },
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.OnnxNumThreads != 2 {
		t.Fatalf("auto OnnxNumThreads = %d, want 2", cfg.OnnxNumThreads)
	}
	if cfg.OnnxNumThreadsClamped {
		t.Fatalf("expected OnnxNumThreadsClamped=false for auto mode")
	}

	// Oversubscribed: 2 jobs * 4 threads = 8 > 4 cores -> clamp to 2 + warning
	cfg2, err := LoadWithOptions(Options{
		Getenv: mapEnv(map[string]string{
			"WORKER_MAX_CPU_CORES": "4",
			"MAX_CONCURRENT_JOBS":  "2",
			"ONNX_NUM_THREADS":     "4",
			"FFMPEG_THREADS":       "6",
		}),
		InDocker: func() bool { return false },
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg2.OnnxNumThreads != 2 || !cfg2.OnnxNumThreadsClamped {
		t.Fatalf("expected clamped OnnxNumThreads=2, got %d (clamped=%v)", cfg2.OnnxNumThreads, cfg2.OnnxNumThreadsClamped)
	}
	if cfg2.FFmpegThreads != 4 {
		t.Fatalf("expected clamped FFmpegThreads=4, got %d", cfg2.FFmpegThreads)
	}
	if len(cfg2.Warnings) < 2 {
		t.Fatalf("expected warnings for clamped threads, got %v", cfg2.Warnings)
	}
}

func TestNormalizedWSURLAndMasterHosts(t *testing.T) {
	cfg, err := LoadWithOptions(Options{
		Getenv: mapEnv(map[string]string{
			"MASTER_WS_URL":  "https://master.internal:3000",
			"API_PUBLIC_URL": "https://api.example.com/api",
		}),
		InDocker: func() bool { return false },
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	wsURL, err := cfg.NormalizedWSURL()
	if err != nil {
		t.Fatalf("NormalizedWSURL error: %v", err)
	}
	if wsURL != "wss://master.internal:3000/ws/node" {
		t.Fatalf("NormalizedWSURL = %q, want wss://master.internal:3000/ws/node", wsURL)
	}
	hosts := cfg.MasterHosts()
	if len(hosts) != 2 || hosts[0] != "master.internal" || hosts[1] != "api.example.com" {
		t.Fatalf("MasterHosts = %v", hosts)
	}
}

func TestLoadDotEnvDoesNotOverrideExisting(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	content := "# comment\nGIGAVOX_TEST_A=from_file\nGIGAVOX_TEST_B=\"quoted_val\"\n"
	if err := os.WriteFile(envPath, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIGAVOX_TEST_A", "from_env")
	t.Cleanup(func() {
		_ = os.Unsetenv("GIGAVOX_TEST_B")
	})

	if err := LoadDotEnv(envPath); err != nil {
		t.Fatalf("LoadDotEnv error: %v", err)
	}
	if got := os.Getenv("GIGAVOX_TEST_A"); got != "from_env" {
		t.Fatalf("GIGAVOX_TEST_A = %q, want from_env", got)
	}
	if got := os.Getenv("GIGAVOX_TEST_B"); got != "quoted_val" {
		t.Fatalf("GIGAVOX_TEST_B = %q, want quoted_val", got)
	}
}

func TestInvalidNodeID(t *testing.T) {
	_, err := LoadWithOptions(Options{
		Getenv:   mapEnv(map[string]string{"NODE_ID": "bad node/id!"}),
		InDocker: func() bool { return false },
	})
	if err == nil || !strings.Contains(err.Error(), "NODE_ID") {
		t.Fatalf("expected invalid NODE_ID error, got %v", err)
	}
}
