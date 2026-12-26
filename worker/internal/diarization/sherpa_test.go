//go:build diarization

package diarization

import (
	"context"
	"errors"
	"testing"

	"github.com/tozix/giga-vox/worker/internal/config"
)

func TestSherpaDiarizerConfigAndMissingModels(t *testing.T) {
	// 1. Disabled by config: never loads models, reports disabled_by_config.
	d1 := New(&config.Config{
		DiarizationEnabled: false,
		ModelsDir:          t.TempDir(),
		OnnxNumThreads:     1,
	}, nil)
	defer d1.Close()

	if !d1.BuildEnabled() {
		t.Fatalf("BuildEnabled = false, want true")
	}
	if d1.Available() {
		t.Fatalf("Available = true, want false when DIARIZATION_ENABLED=false")
	}
	if d1.Reason() != ReasonDisabledByConfig {
		t.Fatalf("Reason = %q, want %q", d1.Reason(), ReasonDisabledByConfig)
	}

	// 2. Enabled by config, missing ONNX files: does NOT panic/fail startup, reports models_missing.
	d2 := New(&config.Config{
		DiarizationEnabled: true,
		ModelsDir:          t.TempDir(),
		OnnxNumThreads:     1,
	}, nil)
	defer d2.Close()

	if !d2.BuildEnabled() {
		t.Fatalf("BuildEnabled = false, want true")
	}
	if d2.Available() {
		t.Fatalf("Available = true, want false when models are missing")
	}
	if d2.Reason() != ReasonModelsMissing {
		t.Fatalf("Reason = %q, want %q", d2.Reason(), ReasonModelsMissing)
	}
	if _, _, err := d2.Diarize(context.Background(), []float32{0.1}, 16000, Options{}); !errors.Is(err, ErrDiarizationUnavailable) {
		t.Fatalf("expected ErrDiarizationUnavailable, got %v", err)
	}
}
