//go:build !diarization

package diarization

import (
	"context"
	"log/slog"

	"github.com/tozix/giga-vox/worker/internal/config"
)

type stubDiarizer struct{}

// New returns a zero-overhead stub diarizer when compiled without `-tags diarization`.
func New(cfg *config.Config, logger *slog.Logger) Diarizer {
	if logger != nil && cfg != nil && cfg.DiarizationEnabled {
		logger.Warn("DIARIZATION_ENABLED=true ignored because worker was compiled without -tags diarization")
	}
	return &stubDiarizer{}
}

func (s *stubDiarizer) BuildEnabled() bool   { return false }
func (s *stubDiarizer) Available() bool      { return false }
func (s *stubDiarizer) Reason() string       { return ReasonDisabledAtBuild }
func (s *stubDiarizer) HasVoiceprints() bool { return false }
func (s *stubDiarizer) BackendName() string  { return "" }
func (s *stubDiarizer) Close()               {}

func (s *stubDiarizer) Diarize(_ context.Context, _ []float32, _ int, _ Options) ([]SpeakerSegment, []RoleInfo, error) {
	return nil, nil, ErrDiarizationUnavailable
}
