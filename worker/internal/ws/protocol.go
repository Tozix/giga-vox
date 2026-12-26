package ws

import (
	"encoding/json"

	"github.com/tozix/giga-vox/worker/internal/diarization"
	"github.com/tozix/giga-vox/worker/internal/resources"
)

// Envelope is the top-level JSON message exchanged over /ws/node.
type Envelope struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

// WorkerCapabilities matches Unified Contracts §1 WorkerCapabilities.
type WorkerCapabilities struct {
	Engine             string   `json:"engine"`
	Runtime            string   `json:"runtime"`
	Device             string   `json:"device"`
	Models             []string `json:"models"`
	DefaultModel       string   `json:"default_model"`
	Diarization        bool     `json:"diarization"`
	DiarizationBuild   bool     `json:"diarization_build"`
	DiarizationEnabled bool     `json:"diarization_enabled"`
	DiarizationReason  *string  `json:"diarization_reason"`
	Voiceprints        bool     `json:"voiceprints"`
	VAD                string   `json:"vad"`
	MaxConcurrentJobs  int      `json:"max_concurrent_jobs"`
}

// WorkerRegisterPayload is sent in `worker_register`.
type WorkerRegisterPayload struct {
	NodeID       string             `json:"node_id"`
	Version      string             `json:"version"`
	Capabilities WorkerCapabilities `json:"capabilities"`
	Resources    resources.Snapshot `json:"resources"`
	RunningTasks []string           `json:"running_tasks"`
}

// HeartbeatPayload is sent in `heartbeat`.
type HeartbeatPayload struct {
	Version      string             `json:"version"`
	Capabilities WorkerCapabilities `json:"capabilities"`
	Resources    resources.Snapshot `json:"resources"`
	RunningTasks []string           `json:"running_tasks"`
}

// WorkerAckPayload is received in `worker_ack`.
type WorkerAckPayload struct {
	NodeID     string `json:"node_id"`
	Accepted   bool   `json:"accepted"`
	ServerTime string `json:"server_time"`
}

// TaskOfferPayload is received in `task_offer`.
type TaskOfferPayload struct {
	TaskID             string `json:"task_id"`
	AudioURL           string `json:"audio_url"`
	AuthRequired       bool   `json:"auth_required"`
	Model              string `json:"model"`
	PunctuationMode    string `json:"punctuation_mode"`
	DiarizationEnabled bool   `json:"diarization_enabled"`
	SpeakerMode        string `json:"speaker_mode"`
	NumSpeakers        *int   `json:"num_speakers"`
	MaxSpeakers        *int   `json:"max_speakers"`
	Attempt            int    `json:"attempt"`
}

// TaskAcceptPayload is sent in `task_accept`.
type TaskAcceptPayload struct {
	TaskID string `json:"task_id"`
}

// TaskRejectPayload is sent in `task_reject`.
type TaskRejectPayload struct {
	TaskID string `json:"task_id"`
	Reason string `json:"reason"`
}

// TaskProgressPayload is sent in `task_progress`.
type TaskProgressPayload struct {
	TaskID          string   `json:"task_id"`
	ProgressPct     float64  `json:"progress_pct"`
	Stage           string   `json:"stage"`
	DurationSeconds *float64 `json:"duration_seconds,omitempty"`
}

// TranscriptSegment matches extended_result.segments[] in Unified Contracts §1.
type TranscriptSegment struct {
	Start   float64 `json:"start"`
	End     float64 `json:"end"`
	Speaker string  `json:"speaker"`
	Role    string  `json:"role,omitempty"`
	Text    string  `json:"text"`
}

// RuntimeProfile describes execution hardware/runtime details.
type RuntimeProfile struct {
	Engine      string `json:"engine"`
	Runtime     string `json:"runtime"`
	Device      string `json:"device"`
	Arch        string `json:"arch"`
	OnnxThreads int    `json:"onnx_threads"`
}

// DiarizationMeta matches extended_result.diarization.
type DiarizationMeta struct {
	Enabled                  bool           `json:"enabled"`
	Backend                  *string        `json:"backend"`
	SelectedBackend          *string        `json:"selected_backend"`
	Pipeline                 string         `json:"pipeline"`
	Mode                     string         `json:"mode"`
	NumSpeakers              *int           `json:"num_speakers"`
	MaxSpeakers              *int           `json:"max_speakers"`
	DiarizationSegmentsCount int            `json:"diarization_segments_count"`
	AssignedSegmentsCount    int            `json:"assigned_segments_count"`
	FallbackReason           *string        `json:"fallback_reason"`
	RuntimeProfile           RuntimeProfile `json:"runtime_profile"`
}

// RoleLabelingMeta matches extended_result.role_labeling.
type RoleLabelingMeta struct {
	Mode  string                 `json:"mode"`
	Roles []diarization.RoleInfo `json:"roles"`
}

// ExtendedResult matches task_result.extended_result.
type ExtendedResult struct {
	RawText                   string              `json:"raw_text"`
	NormalizedText            string              `json:"normalized_text"`
	SpeakerText               string              `json:"speaker_text"`
	SpeakerTextWithTimestamps string              `json:"speaker_text_with_timestamps"`
	ModelRequested            string              `json:"model_requested"`
	ModelResolved             string              `json:"model_resolved"`
	PunctuationMode           string              `json:"punctuation_mode"`
	Segments                  []TranscriptSegment `json:"segments"`
	Diarization               DiarizationMeta     `json:"diarization"`
	RoleLabeling              RoleLabelingMeta    `json:"role_labeling"`
}

// TaskResultPayload is sent in `task_result`.
type TaskResultPayload struct {
	TaskID          string         `json:"task_id"`
	TranscriptText  string         `json:"transcript_text"`
	TextLength      int            `json:"text_length"`
	ProcessingTime  float64        `json:"processing_time"`
	DurationSeconds float64        `json:"duration_seconds"`
	ExtendedResult  ExtendedResult `json:"extended_result"`
}

// TaskFailedPayload is sent in `task_failed`.
type TaskFailedPayload struct {
	TaskID    string `json:"task_id"`
	Error     string `json:"error"`
	Code      string `json:"code"`
	Retryable bool   `json:"retryable"`
}

// TaskAckPayload is received in `task_ack`.
type TaskAckPayload struct {
	TaskID  string `json:"task_id"`
	OK      bool   `json:"ok"`
	Skipped bool   `json:"skipped"`
}

// MarshalEnvelope serializes an event and its payload into a single JSON frame.
func MarshalEnvelope(event string, data any) ([]byte, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return json.Marshal(Envelope{
		Event: event,
		Data:  raw,
	})
}

// StrPtr returns a pointer to s, or nil when s is empty.
func StrPtr(s string) *string {
	if s == "" {
		return nil
	}
	cp := s
	return &cp
}
