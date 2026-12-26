package pipeline

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/tozix/giga-vox/worker/internal/asr"
	"github.com/tozix/giga-vox/worker/internal/audio"
	"github.com/tozix/giga-vox/worker/internal/config"
	"github.com/tozix/giga-vox/worker/internal/diarization"
	"github.com/tozix/giga-vox/worker/internal/ws"
)

var (
	ErrASRFailed         = errors.New("asr_failed")
	ErrDiarizationFailed = errors.New("diarization_failed")
)

// ProgressFunc receives progress updates during task execution.
type ProgressFunc func(stage string, pct float64, durationSec *float64)

// TaskRequest defines the inputs for a single transcription execution.
type TaskRequest struct {
	TaskID             string
	AudioURL           string
	LocalFilePath      string
	AuthRequired       bool
	Model              string
	PunctuationMode    string
	DiarizationEnabled bool
	SpeakerMode        string
	NumSpeakers        *int
	MaxSpeakers        *int
}

// Executor orchestrates download -> ffmpeg -> VAD -> optional diarization -> ASR -> result formatting.
type Executor struct {
	cfg        *config.Config
	downloader *audio.Downloader
	vad        *asr.VAD
	asrEngine  *asr.Engine
	diarizer   diarization.Diarizer
	logger     *slog.Logger
}

// NewExecutor creates a reusable Executor shared across worker tasks and transcribe-cli.
func NewExecutor(
	cfg *config.Config,
	downloader *audio.Downloader,
	vad *asr.VAD,
	asrEngine *asr.Engine,
	diarizer diarization.Diarizer,
	logger *slog.Logger,
) *Executor {
	if logger == nil {
		logger = slog.Default()
	}
	return &Executor{
		cfg:        cfg,
		downloader: downloader,
		vad:        vad,
		asrEngine:  asrEngine,
		diarizer:   diarizer,
		logger:     logger,
	}
}

// Capabilities constructs the honest WorkerCapabilities snapshot for registration and heartbeats.
func (e *Executor) Capabilities() ws.WorkerCapabilities {
	models := e.asrEngine.AvailableModels()
	if len(models) == 0 {
		models = []string{asr.ModelV4RNNT}
	}
	var reason *string
	if !e.diarizer.Available() {
		reason = ws.StrPtr(e.diarizer.Reason())
	}
	return ws.WorkerCapabilities{
		Engine:             "sherpa-onnx",
		Runtime:            "go",
		Device:             "cpu",
		Models:             models,
		DefaultModel:       e.asrEngine.DefaultModel(),
		Diarization:        e.diarizer.Available(),
		DiarizationBuild:   e.diarizer.BuildEnabled(),
		DiarizationEnabled: e.cfg.DiarizationEnabled,
		DiarizationReason:  reason,
		Voiceprints:        e.diarizer.HasVoiceprints(),
		VAD:                "silero",
		MaxConcurrentJobs:  e.cfg.MaxConcurrentJobs,
	}
}

// Execute runs the full transcription pipeline for req within ctx.
func (e *Executor) Execute(ctx context.Context, req TaskRequest, onProgress ProgressFunc) (ws.TaskResultPayload, error) {
	startedAt := time.Now()
	emit := func(stage string, pct float64, dur *float64) {
		if onProgress != nil {
			onProgress(stage, math.Round(pct*10)/10, dur)
		}
	}

	// 1. Acquire input audio file (download or local path).
	inputPath := req.LocalFilePath
	if inputPath == "" {
		if e.downloader == nil {
			return ws.TaskResultPayload{}, fmt.Errorf("%w: downloader not configured", audio.ErrDownload)
		}
		emit("downloading", 5.0, nil)
		dlPath, sizeBytes, err := e.downloader.Download(ctx, req.AudioURL, req.AuthRequired)
		if err != nil {
			return ws.TaskResultPayload{}, err
		}
		defer os.Remove(dlPath)
		inputPath = dlPath
		e.logger.Debug("audio downloaded", "task_id", req.TaskID, "bytes", sizeBytes)
	}

	if err := ctx.Err(); err != nil {
		return ws.TaskResultPayload{}, err
	}

	// 2. Convert to 16kHz mono float32 WAV via ffmpeg (temporary WAV deleted automatically).
	emit("converting", 15.0, nil)
	samples, durationSec, err := audio.ConvertToWAV16kMono(ctx, inputPath, e.cfg.FFmpegThreads, e.cfg.MaxAudioDurationSec)
	if err != nil {
		return ws.TaskResultPayload{}, err
	}
	durRounded := math.Round(durationSec*100) / 100
	durPtr := &durRounded

	if err := ctx.Err(); err != nil {
		return ws.TaskResultPayload{}, err
	}

	// 3. VAD segmentation.
	emit("vad", 25.0, durPtr)
	vadSegments := e.vad.Detect(samples, audio.TargetSampleRate)

	// 4. Optional speaker diarization.
	type speechChunk struct {
		start   float64
		end     float64
		speaker string
		role    string
		samples []float32
	}

	punctMode := asr.NormalizePunctuationMode(req.PunctuationMode)
	speakerMode := strings.TrimSpace(req.SpeakerMode)
	if speakerMode == "" {
		speakerMode = "fixed_2"
	}

	diarMeta := ws.DiarizationMeta{
		Enabled:     req.DiarizationEnabled,
		Pipeline:    "sherpa-onnx",
		Mode:        speakerMode,
		NumSpeakers: req.NumSpeakers,
		MaxSpeakers: req.MaxSpeakers,
		RuntimeProfile: ws.RuntimeProfile{
			Engine:      "sherpa-onnx",
			Runtime:     "go",
			Device:      "cpu",
			Arch:        runtime.GOARCH,
			OnnxThreads: e.cfg.OnnxNumThreads,
		},
	}
	roleMeta := ws.RoleLabelingMeta{
		Mode:  "none",
		Roles: []diarization.RoleInfo{},
	}

	chunks := make([]speechChunk, 0, len(vadSegments))

	if req.DiarizationEnabled {
		if !e.diarizer.Available() {
			return ws.TaskResultPayload{}, fmt.Errorf("%w: %s", ErrDiarizationFailed, e.diarizer.Reason())
		}
		emit("diarization", 35.0, durPtr)
		backendName := e.diarizer.BackendName()
		diarMeta.Backend = ws.StrPtr(backendName)
		diarMeta.SelectedBackend = ws.StrPtr(backendName)

		audioHint := req.AudioURL
		if audioHint == "" {
			audioHint = req.LocalFilePath
		}
		diarSegs, roles, err := e.diarizer.Diarize(ctx, samples, audio.TargetSampleRate, diarization.Options{
			SpeakerMode: speakerMode,
			NumSpeakers: req.NumSpeakers,
			MaxSpeakers: req.MaxSpeakers,
			AudioHint:   audioHint,
		})
		if err != nil {
			return ws.TaskResultPayload{}, fmt.Errorf("%w: %v", ErrDiarizationFailed, err)
		}

		diarMeta.DiarizationSegmentsCount = len(diarSegs)
		if len(roles) > 0 {
			roleMeta.Mode = "voiceprint"
			roleMeta.Roles = roles
		}

		if len(diarSegs) > 0 {
			for _, ds := range diarSegs {
				startIdx := max(0, int(math.Floor(ds.Start*float64(audio.TargetSampleRate))))
				endIdx := min(len(samples), int(math.Ceil(ds.End*float64(audio.TargetSampleRate))))
				if endIdx <= startIdx {
					continue
				}
				// Sub-chunk long speaker turns so GigaAM stays within MAX_SEGMENT_SEC.
				turnSamples := samples[startIdx:endIdx]
				subSegs := asr.UniformSplit(turnSamples, audio.TargetSampleRate, e.cfg.MaxSegmentSec)
				for _, sub := range subSegs {
					chunks = append(chunks, speechChunk{
						start:   roundSec(ds.Start + sub.Start),
						end:     roundSec(ds.Start + sub.End),
						speaker: ds.Speaker,
						role:    ds.Role,
						samples: sub.Samples,
					})
				}
			}
		} else {
			diarMeta.FallbackReason = ws.StrPtr("no_diarization_segments")
		}
	}

	// Non-diarized path (or fallback when diarization returned 0 segments): use VAD segments with "Спикер 1".
	if len(chunks) == 0 {
		for _, vs := range vadSegments {
			chunks = append(chunks, speechChunk{
				start:   vs.Start,
				end:     vs.End,
				speaker: "Спикер 1",
				samples: vs.Samples,
			})
		}
	}

	// 5. ASR decoding per segment.
	emit("transcribing", 40.0, durPtr)
	requestedModel := strings.TrimSpace(req.Model)
	if requestedModel == "" {
		requestedModel = e.asrEngine.DefaultModel()
	}
	resolvedModel := e.asrEngine.DefaultModel()
	if r, _, _ := asr.ResolveModel(requestedModel, e.asrEngine.AvailableModels()); r != "" {
		resolvedModel = r
	}

	segments := make([]ws.TranscriptSegment, 0, len(chunks))
	e2eParts := make([]string, 0, len(chunks))

	for i, ch := range chunks {
		if err := ctx.Err(); err != nil {
			return ws.TaskResultPayload{}, err
		}

		text, resolved, err := e.asrEngine.Recognize(requestedModel, ch.samples, audio.TargetSampleRate)
		if err != nil {
			return ws.TaskResultPayload{}, fmt.Errorf("%w: %v", ErrASRFailed, err)
		}
		resolvedModel = resolved

		if text != "" {
			segText, _, _ := asr.ApplyPunctuationMode(text, punctMode)
			e2eParts = append(e2eParts, text)
			segments = append(segments, ws.TranscriptSegment{
				Start:   ch.start,
				End:     ch.end,
				Speaker: ch.speaker,
				Role:    ch.role,
				Text:    segText,
			})
		}

		pct := 40.0 + 52.0*float64(i+1)/float64(max(1, len(chunks)))
		emit("transcribing", pct, durPtr)
	}

	if req.DiarizationEnabled {
		diarMeta.AssignedSegmentsCount = len(segments)
	}

	// 6. Format final result payload.
	emit("saving_result", 95.0, durPtr)
	combinedE2E := strings.Join(e2eParts, " ")
	transcriptText, rawText, normalizedText := asr.ApplyPunctuationMode(combinedE2E, punctMode)
	speakerText, speakerTextTS := formatSpeakerTexts(segments)

	procTime := math.Round(time.Since(startedAt).Seconds()*1000) / 1000

	return ws.TaskResultPayload{
		TaskID:          req.TaskID,
		TranscriptText:  transcriptText,
		TextLength:      utf8.RuneCountInString(transcriptText),
		ProcessingTime:  procTime,
		DurationSeconds: durRounded,
		ExtendedResult: ws.ExtendedResult{
			RawText:                   rawText,
			NormalizedText:            normalizedText,
			SpeakerText:               speakerText,
			SpeakerTextWithTimestamps: speakerTextTS,
			ModelRequested:            requestedModel,
			ModelResolved:             resolvedModel,
			PunctuationMode:           punctMode,
			Segments:                  segments,
			Diarization:               diarMeta,
			RoleLabeling:              roleMeta,
		},
	}, nil
}

// ClassifyError maps pipeline errors to Unified Contracts §1 task_failed error codes.
func ClassifyError(err error) (code string, retryable bool) {
	switch {
	case err == nil:
		return "", false
	case errors.Is(err, audio.ErrSSRFBlocked):
		return "ssrf_blocked", false
	case errors.Is(err, audio.ErrFileTooLarge):
		return "file_too_large", false
	case errors.Is(err, audio.ErrDownload):
		return "download_failed", true
	case errors.Is(err, audio.ErrDurationExceeded):
		return "duration_exceeded", false
	case errors.Is(err, audio.ErrFFmpegFailed):
		return "ffmpeg_failed", false
	case errors.Is(err, ErrDiarizationFailed):
		return "diarization_failed", false
	case errors.Is(err, ErrASRFailed):
		return "asr_failed", false
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout", true
	default:
		return "internal", false
	}
}

func formatSpeakerTexts(segments []ws.TranscriptSegment) (plain string, withTimestamps string) {
	if len(segments) == 0 {
		return "", ""
	}
	var plainLines []string
	var tsLines []string
	for _, seg := range segments {
		label := seg.Speaker
		if seg.Role == "operator" {
			label = fmt.Sprintf("%s (оператор)", seg.Speaker)
		} else if seg.Role == "client" {
			label = fmt.Sprintf("%s (клиент)", seg.Speaker)
		}
		plainLines = append(plainLines, fmt.Sprintf("%s: %s", label, seg.Text))
		tsLines = append(tsLines, fmt.Sprintf("[%s - %s] %s: %s", formatClock(seg.Start), formatClock(seg.End), label, seg.Text))
	}
	return strings.Join(plainLines, "\n"), strings.Join(tsLines, "\n")
}

func formatClock(sec float64) string {
	total := max(0, int(math.Floor(sec)))
	hours := total / 3600
	mins := (total % 3600) / 60
	secs := total % 60
	if hours > 0 {
		return fmt.Sprintf("%d:%02d:%02d", hours, mins, secs)
	}
	return fmt.Sprintf("%d:%02d", mins, secs)
}

func roundSec(v float64) float64 {
	return math.Round(v*1000) / 1000
}
