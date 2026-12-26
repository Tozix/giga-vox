//go:build !diarization

package diarization

import (
	"context"
	"errors"
	"testing"

	"github.com/tozix/giga-vox/worker/internal/config"
)

func TestStubDiarizer(t *testing.T) {
	d := New(&config.Config{DiarizationEnabled: true}, nil)
	defer d.Close()

	if d.BuildEnabled() {
		t.Fatalf("BuildEnabled = true, want false")
	}
	if d.Available() {
		t.Fatalf("Available = true, want false")
	}
	if d.Reason() != ReasonDisabledAtBuild {
		t.Fatalf("Reason = %q, want %q", d.Reason(), ReasonDisabledAtBuild)
	}
	if d.HasVoiceprints() {
		t.Fatalf("HasVoiceprints = true, want false")
	}
	if _, _, err := d.Diarize(context.Background(), []float32{0.1}, 16000, Options{}); !errors.Is(err, ErrDiarizationUnavailable) {
		t.Fatalf("expected ErrDiarizationUnavailable, got %v", err)
	}
}
