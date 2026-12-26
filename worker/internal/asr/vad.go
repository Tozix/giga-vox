package asr

import (
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sync"

	sherpa "github.com/k2-fsa/sherpa-onnx-go/v2/sherpa_onnx"

	"github.com/tozix/giga-vox/worker/internal/audio"
	"github.com/tozix/giga-vox/worker/internal/config"
)

const (
	sileroWindowSize = 512
	defaultMergeGap  = 0.5
)

// Segment represents a speech interval with audio samples and timestamps in seconds.
type Segment struct {
	Start   float64
	End     float64
	Samples []float32
}

// VAD wraps Silero VAD ONNX via sherpa-onnx-go/v2.
type VAD struct {
	mu            sync.Mutex
	detector      *sherpa.VoiceActivityDetector
	maxSegmentSec float64
	mergeGapSec   float64
	logger        *slog.Logger
}

// NewVAD initializes Silero VAD from <MODELS_DIR>/silero_vad.onnx on CPU with 1 thread.
func NewVAD(cfg *config.Config, logger *slog.Logger) (*VAD, error) {
	if logger == nil {
		logger = slog.Default()
	}
	modelPath := filepath.Join(cfg.ModelsDir, "silero_vad.onnx")
	if _, err := os.Stat(modelPath); err != nil {
		return nil, fmt.Errorf("silero VAD model not found at %s: %w", modelPath, err)
	}

	vadCfg := &sherpa.VadModelConfig{
		SileroVad: sherpa.SileroVadModelConfig{
			Model:              modelPath,
			Threshold:          cfg.VADThreshold,
			MinSilenceDuration: cfg.VADMinSilenceSec,
			MinSpeechDuration:  cfg.VADMinSpeechSec,
			WindowSize:         sileroWindowSize,
			MaxSpeechDuration:  float32(cfg.MaxSegmentSec),
		},
		SampleRate: audio.TargetSampleRate,
		NumThreads: 1,
		Provider:   "cpu",
		Debug:      0,
	}

	bufSec := float32(math.Max(60.0, cfg.MaxSegmentSec*3.0))
	detector := sherpa.NewVoiceActivityDetector(vadCfg, bufSec)
	if detector == nil {
		return nil, errors.New("failed to create Silero VoiceActivityDetector")
	}

	logger.Info("Silero VAD initialized",
		"model", modelPath,
		"threshold", cfg.VADThreshold,
		"min_silence_sec", cfg.VADMinSilenceSec,
		"min_speech_sec", cfg.VADMinSpeechSec,
		"max_segment_sec", cfg.MaxSegmentSec,
	)

	return &VAD{
		detector:      detector,
		maxSegmentSec: cfg.MaxSegmentSec,
		mergeGapSec:   defaultMergeGap,
		logger:        logger,
	}, nil
}

// Close releases underlying native sherpa-onnx resources.
func (v *VAD) Close() {
	if v == nil {
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.detector != nil {
		sherpa.DeleteVoiceActivityDetector(v.detector)
		v.detector = nil
	}
}

// Detect splits 16kHz mono float32 audio into bounded speech segments.
// Short pauses are merged up to maxSegmentSec; if VAD produces no segments on non-empty audio,
// it falls back to uniform chunking by maxSegmentSec.
func (v *VAD) Detect(samples []float32, sampleRate int) []Segment {
	if len(samples) == 0 || sampleRate <= 0 {
		return nil
	}
	if v == nil || v.detector == nil {
		return UniformSplit(samples, sampleRate, v.maxSegOrDefault())
	}

	v.mu.Lock()
	defer v.mu.Unlock()
	if v.detector == nil {
		return UniformSplit(samples, sampleRate, v.maxSegOrDefault())
	}

	v.detector.Reset()

	var raw []Segment
	collect := func() {
		for !v.detector.IsEmpty() {
			s := v.detector.Front()
			v.detector.Pop()
			if s == nil || len(s.Samples) == 0 {
				continue
			}
			startSec := float64(s.Start) / float64(sampleRate)
			endSec := float64(s.Start+int64(len(s.Samples))) / float64(sampleRate)
			raw = append(raw, Segment{
				Start:   startSec,
				End:     endSec,
				Samples: s.Samples,
			})
		}
	}

	for offset := 0; offset < len(samples); offset += sileroWindowSize {
		end := offset + sileroWindowSize
		var chunk []float32
		if end <= len(samples) {
			chunk = samples[offset:end]
		} else {
			chunk = make([]float32, sileroWindowSize)
			copy(chunk, samples[offset:])
		}
		v.detector.AcceptWaveform(chunk)
		collect()
	}

	v.detector.Flush()
	collect()

	if len(raw) == 0 {
		v.logger.Debug("VAD detected no speech segments; falling back to uniform chunking",
			"duration_sec", float64(len(samples))/float64(sampleRate),
		)
		return UniformSplit(samples, sampleRate, v.maxSegOrDefault())
	}

	return MergeAndBoundSegments(raw, samples, sampleRate, v.maxSegOrDefault(), v.mergeGapSec)
}

func (v *VAD) maxSegOrDefault() float64 {
	if v != nil && v.maxSegmentSec > 0 {
		return v.maxSegmentSec
	}
	return 25.0
}

// MergeAndBoundSegments merges adjacent segments separated by <= mergeGapSec when their combined
// span stays <= maxSegmentSec, and splits any segment exceeding maxSegmentSec.
func MergeAndBoundSegments(raw []Segment, fullAudio []float32, sampleRate int, maxSegmentSec, mergeGapSec float64) []Segment {
	if len(raw) == 0 || sampleRate <= 0 {
		return nil
	}
	if maxSegmentSec <= 0 {
		maxSegmentSec = 25.0
	}

	// Step 1: Split any individual raw segment longer than maxSegmentSec.
	bounded := make([]Segment, 0, len(raw))
	for _, seg := range raw {
		if seg.End <= seg.Start {
			continue
		}
		if seg.End-seg.Start <= maxSegmentSec {
			bounded = append(bounded, sliceFromAudio(fullAudio, sampleRate, seg.Start, seg.End, seg.Samples))
			continue
		}
		for cur := seg.Start; cur < seg.End; cur += maxSegmentSec {
			nextEnd := math.Min(cur+maxSegmentSec, seg.End)
			if nextEnd-cur < 0.05 {
				break
			}
			bounded = append(bounded, sliceFromAudio(fullAudio, sampleRate, cur, nextEnd, nil))
		}
	}

	if len(bounded) <= 1 || mergeGapSec <= 0 {
		return bounded
	}

	// Step 2: Merge short pauses when combined span remains <= maxSegmentSec.
	merged := make([]Segment, 0, len(bounded))
	cur := bounded[0]
	for i := 1; i < len(bounded); i++ {
		next := bounded[i]
		gap := next.Start - cur.End
		combinedDur := next.End - cur.Start
		if gap <= mergeGapSec && combinedDur <= maxSegmentSec {
			cur = sliceFromAudio(fullAudio, sampleRate, cur.Start, next.End, nil)
		} else {
			merged = append(merged, cur)
			cur = next
		}
	}
	merged = append(merged, cur)
	return merged
}

// UniformSplit divides audio evenly into chunks of at most maxSegmentSec seconds.
func UniformSplit(samples []float32, sampleRate int, maxSegmentSec float64) []Segment {
	if len(samples) == 0 || sampleRate <= 0 {
		return nil
	}
	if maxSegmentSec <= 0 {
		maxSegmentSec = 25.0
	}
	chunkLen := int(math.Round(maxSegmentSec * float64(sampleRate)))
	if chunkLen < 1 {
		chunkLen = sampleRate
	}

	out := make([]Segment, 0, (len(samples)+chunkLen-1)/chunkLen)
	for startIdx := 0; startIdx < len(samples); startIdx += chunkLen {
		endIdx := min(startIdx+chunkLen, len(samples))
		out = append(out, Segment{
			Start:   roundSec(float64(startIdx) / float64(sampleRate)),
			End:     roundSec(float64(endIdx) / float64(sampleRate)),
			Samples: samples[startIdx:endIdx],
		})
	}
	return out
}

func sliceFromAudio(fullAudio []float32, sampleRate int, startSec, endSec float64, fallback []float32) Segment {
	if len(fullAudio) > 0 {
		startIdx := max(0, int(math.Floor(startSec*float64(sampleRate))))
		endIdx := min(len(fullAudio), int(math.Ceil(endSec*float64(sampleRate))))
		if endIdx > startIdx {
			return Segment{
				Start:   roundSec(float64(startIdx) / float64(sampleRate)),
				End:     roundSec(float64(endIdx) / float64(sampleRate)),
				Samples: fullAudio[startIdx:endIdx],
			}
		}
	}
	return Segment{
		Start:   roundSec(startSec),
		End:     roundSec(endSec),
		Samples: fallback,
	}
}

func roundSec(v float64) float64 {
	return math.Round(v*1000) / 1000
}
