package diarization

import (
	"context"
	"errors"
)

// Typed reasons matching Unified Contracts §1 WorkerCapabilities.diarization_reason.
const (
	ReasonDisabledAtBuild  = "disabled_at_build"
	ReasonDisabledByConfig = "disabled_by_config"
	ReasonModelsMissing    = "models_missing"
	ReasonInitFailed       = "init_failed"
)

// ErrDiarizationUnavailable is returned when Diarize is called on a disabled/uninitialized diarizer.
var ErrDiarizationUnavailable = errors.New("diarization is not available on this worker")

// Options configures a single diarization invocation.
type Options struct {
	SpeakerMode string
	NumSpeakers *int
	MaxSpeakers *int
	AudioHint   string
}

// SpeakerSegment represents a diarized time interval belonging to one speaker.
type SpeakerSegment struct {
	Start      float64
	End        float64
	SpeakerID  int
	Speaker    string
	Role       string
	Confidence float64
}

// RoleInfo describes acoustic role assignment for a speaker cluster.
type RoleInfo struct {
	Speaker      string  `json:"speaker"`
	Role         string  `json:"role"`
	OperatorName string  `json:"operator_name,omitempty"`
	Similarity   float64 `json:"similarity,omitempty"`
	Source       string  `json:"source,omitempty"`
}

// Diarizer abstracts optional speaker diarization and voiceprint role matching.
type Diarizer interface {
	BuildEnabled() bool
	Available() bool
	Reason() string
	HasVoiceprints() bool
	BackendName() string
	Diarize(ctx context.Context, samples []float32, sampleRate int, opts Options) ([]SpeakerSegment, []RoleInfo, error)
	Close()
}
