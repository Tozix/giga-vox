//go:build diarization

package diarization

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"

	sherpa "github.com/k2-fsa/sherpa-onnx-go/v2/sherpa_onnx"

	"github.com/tozix/giga-vox/worker/internal/config"
)

type sherpaDiarizer struct {
	mu                  sync.Mutex
	sd                  *sherpa.OfflineSpeakerDiarization
	extractor           *sherpa.SpeakerEmbeddingExtractor
	voiceprints         *VoiceprintStore
	voiceprintThreshold float64
	available           bool
	reason              string
	logger              *slog.Logger
}

// New initializes CPU-only sherpa-onnx speaker diarization when compiled with `-tags diarization`.
// If DIARIZATION_ENABLED=false or models are absent, it returns an unavailable diarizer with an honest reason
// without loading diarization models into RAM.
func New(cfg *config.Config, logger *slog.Logger) Diarizer {
	if logger == nil {
		logger = slog.Default()
	}
	d := &sherpaDiarizer{
		voiceprintThreshold: cfg.VoiceprintThreshold,
		logger:              logger,
	}

	if !cfg.DiarizationEnabled {
		d.reason = ReasonDisabledByConfig
		logger.Info("speaker diarization compiled in but disabled by DIARIZATION_ENABLED=false")
		return d
	}

	segModel, embModel, ok := discoverDiarizationModels(cfg.ModelsDir)
	if !ok {
		d.reason = ReasonModelsMissing
		logger.Warn("speaker diarization enabled, but ONNX models are missing; reporting unavailable",
			"models_dir", cfg.ModelsDir,
			"segmentation_found", segModel != "",
			"embedding_found", embModel != "",
		)
		return d
	}

	sdCfg := &sherpa.OfflineSpeakerDiarizationConfig{
		Segmentation: sherpa.OfflineSpeakerSegmentationModelConfig{
			Pyannote: sherpa.OfflineSpeakerSegmentationPyannoteModelConfig{
				Model: segModel,
			},
			NumThreads: cfg.OnnxNumThreads,
			Provider:   "cpu",
			Debug:      0,
		},
		Embedding: sherpa.SpeakerEmbeddingExtractorConfig{
			Model:      embModel,
			NumThreads: cfg.OnnxNumThreads,
			Provider:   "cpu",
			Debug:      0,
		},
		Clustering: sherpa.FastClusteringConfig{
			NumClusters: -1,
			Threshold:   0.5,
		},
		MinDurationOn:  0.2,
		MinDurationOff: 0.3,
	}

	sd := sherpa.NewOfflineSpeakerDiarization(sdCfg)
	if sd == nil {
		d.reason = ReasonInitFailed
		logger.Error("failed to initialize sherpa-onnx OfflineSpeakerDiarization",
			"segmentation", segModel,
			"embedding", embModel,
		)
		return d
	}

	d.sd = sd
	d.available = true
	d.reason = ""

	logger.Info("speaker diarization initialized",
		"segmentation", segModel,
		"embedding", embModel,
		"onnx_threads", cfg.OnnxNumThreads,
	)

	if cfg.VoiceprintEnabled {
		store, err := LoadVoiceprintStore(cfg.VoiceprintDir, logger)
		if err != nil {
			logger.Warn("failed to load voiceprints directory", "dir", cfg.VoiceprintDir, "error", err)
		} else if store.Count() > 0 {
			ext := sherpa.NewSpeakerEmbeddingExtractor(&sherpa.SpeakerEmbeddingExtractorConfig{
				Model:      embModel,
				NumThreads: cfg.OnnxNumThreads,
				Provider:   "cpu",
				Debug:      0,
			})
			if ext == nil {
				logger.Warn("failed to initialize SpeakerEmbeddingExtractor for voiceprints")
			} else {
				d.extractor = ext
				d.voiceprints = store
				logger.Info("operator voiceprints loaded",
					"dir", cfg.VoiceprintDir,
					"profiles", store.Count(),
					"threshold", cfg.VoiceprintThreshold,
					"embedding_dim", ext.Dim(),
				)
			}
		} else {
			logger.Info("voiceprint matching enabled, no enrolled profiles found", "dir", cfg.VoiceprintDir)
		}
	}

	return d
}

func (d *sherpaDiarizer) BuildEnabled() bool { return true }
func (d *sherpaDiarizer) Available() bool    { return d.available }
func (d *sherpaDiarizer) Reason() string     { return d.reason }

func (d *sherpaDiarizer) HasVoiceprints() bool {
	return d.available && d.extractor != nil && d.voiceprints != nil && d.voiceprints.Count() > 0
}

func (d *sherpaDiarizer) BackendName() string {
	if !d.available {
		return ""
	}
	return "sherpa-onnx"
}

func (d *sherpaDiarizer) Close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sd != nil {
		sherpa.DeleteOfflineSpeakerDiarization(d.sd)
		d.sd = nil
	}
	if d.extractor != nil {
		sherpa.DeleteSpeakerEmbeddingExtractor(d.extractor)
		d.extractor = nil
	}
	d.available = false
}

func (d *sherpaDiarizer) Diarize(ctx context.Context, samples []float32, sampleRate int, opts Options) ([]SpeakerSegment, []RoleInfo, error) {
	if !d.available || d.sd == nil {
		return nil, nil, ErrDiarizationUnavailable
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if len(samples) == 0 {
		return nil, nil, nil
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sd == nil {
		return nil, nil, ErrDiarizationUnavailable
	}

	clustering := sherpa.FastClusteringConfig{
		NumClusters: -1,
		Threshold:   0.5,
	}
	if opts.NumSpeakers != nil && *opts.NumSpeakers > 0 {
		clustering.NumClusters = *opts.NumSpeakers
	} else if strings.EqualFold(strings.TrimSpace(opts.SpeakerMode), "fixed_2") {
		clustering.NumClusters = 2
	}

	d.sd.SetConfig(&sherpa.OfflineSpeakerDiarizationConfig{
		Clustering: clustering,
	})

	rawSegs := d.sd.Process(samples)
	if len(rawSegs) == 0 {
		return nil, nil, nil
	}

	// Normalize speaker IDs into deterministic 1-based labels by order of first appearance.
	speakerMap := make(map[int]int)
	nextID := 1
	segments := make([]SpeakerSegment, 0, len(rawSegs))
	speakerLabels := make([]string, 0, 4)

	for _, seg := range rawSegs {
		normID, exists := speakerMap[seg.Speaker]
		if !exists {
			normID = nextID
			speakerMap[seg.Speaker] = normID
			nextID++
			speakerLabels = append(speakerLabels, fmt.Sprintf("Спикер %d", normID))
		}
		segments = append(segments, SpeakerSegment{
			Start:      math.Round(float64(seg.Start)*1000) / 1000,
			End:        math.Round(float64(seg.End)*1000) / 1000,
			SpeakerID:  normID,
			Speaker:    fmt.Sprintf("Спикер %d", normID),
			Confidence: float64(seg.Confidence),
		})
	}

	// Optional acoustic voiceprint matching for operator/client role labeling.
	var roles []RoleInfo
	if d.HasVoiceprints() {
		profiles := d.voiceprints.ProfilesForHint(opts.AudioHint)
		if len(profiles) > 0 {
			matches := d.matchSpeakers(samples, sampleRate, segments, profiles)
			rolesBySpeaker, roleInfos := AssignRolesFromMatches(speakerLabels, matches)
			roles = roleInfos
			for i := range segments {
				if role, ok := rolesBySpeaker[segments[i].Speaker]; ok {
					segments[i].Role = role
				}
			}
		}
	}

	return segments, roles, nil
}

func (d *sherpaDiarizer) matchSpeakers(samples []float32, sampleRate int, segments []SpeakerSegment, profiles []VoiceprintProfile) map[string]VoiceprintMatch {
	bySpeaker := make(map[string][]SpeakerSegment)
	for _, seg := range segments {
		if seg.End-seg.Start >= 0.4 {
			bySpeaker[seg.Speaker] = append(bySpeaker[seg.Speaker], seg)
		}
	}

	matches := make(map[string]VoiceprintMatch)
	for speaker, spSegs := range bySpeaker {
		emb := d.extractMeanEmbedding(samples, sampleRate, spSegs)
		if len(emb) == 0 {
			continue
		}
		if match, ok := MatchEmbedding(emb, profiles, d.voiceprintThreshold); ok {
			matches[speaker] = match
		}
	}
	return matches
}

func (d *sherpaDiarizer) extractMeanEmbedding(samples []float32, sampleRate int, segments []SpeakerSegment) []float32 {
	if d.extractor == nil || sampleRate <= 0 || len(samples) == 0 {
		return nil
	}
	dim := d.extractor.Dim()
	if dim <= 0 {
		return nil
	}

	sum := make([]float64, dim)
	count := 0
	const maxSegments = 20

	for _, seg := range segments {
		if count >= maxSegments {
			break
		}
		startIdx := max(0, int(math.Floor(seg.Start*float64(sampleRate))))
		endIdx := min(len(samples), int(math.Ceil(seg.End*float64(sampleRate))))
		if endIdx-startIdx < sampleRate/2 { // require >= 0.5s for stable embedding
			continue
		}

		stream := d.extractor.CreateStream()
		if stream == nil {
			continue
		}
		stream.AcceptWaveform(sampleRate, samples[startIdx:endIdx])
		stream.InputFinished()
		var emb []float32
		if d.extractor.IsReady(stream) {
			emb = d.extractor.Compute(stream)
		}
		sherpa.DeleteOnlineStream(stream)

		if len(emb) == dim {
			normed := L2Normalize(emb)
			for i := 0; i < dim; i++ {
				sum[i] += float64(normed[i])
			}
			count++
		}
	}

	if count == 0 {
		return nil
	}
	avg := make([]float32, dim)
	for i := 0; i < dim; i++ {
		avg[i] = float32(sum[i] / float64(count))
	}
	return L2Normalize(avg)
}

func discoverDiarizationModels(modelsDir string) (segModel, embModel string, ok bool) {
	segCandidates := []string{
		filepath.Join(modelsDir, "diarization", "pyannote-segmentation-3-0", "model.int8.onnx"),
		filepath.Join(modelsDir, "diarization", "pyannote-segmentation-3-0", "model.onnx"),
		filepath.Join(modelsDir, "diarization", "sherpa-onnx-pyannote-segmentation-3-0", "model.int8.onnx"),
		filepath.Join(modelsDir, "diarization", "sherpa-onnx-pyannote-segmentation-3-0", "model.onnx"),
		filepath.Join(modelsDir, "sherpa-onnx-pyannote-segmentation-3-0", "model.int8.onnx"),
		filepath.Join(modelsDir, "sherpa-onnx-pyannote-segmentation-3-0", "model.onnx"),
		filepath.Join(modelsDir, "diarization", "segmentation.onnx"),
	}
	for _, p := range segCandidates {
		if fileExists(p) {
			segModel = p
			break
		}
	}

	embCandidates := []string{
		filepath.Join(modelsDir, "diarization", "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
		filepath.Join(modelsDir, "diarization", "wespeaker_en_voxceleb_resnet34_LM.onnx"),
		filepath.Join(modelsDir, "diarization", "embedding.onnx"),
		filepath.Join(modelsDir, "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
	}
	for _, p := range embCandidates {
		if fileExists(p) {
			embModel = p
			break
		}
	}

	if embModel == "" {
		if entries, err := os.ReadDir(filepath.Join(modelsDir, "diarization")); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					continue
				}
				lower := strings.ToLower(e.Name())
				if strings.HasSuffix(lower, ".onnx") && (strings.Contains(lower, "3dspeaker") || strings.Contains(lower, "wespeaker") || strings.Contains(lower, "speaker")) {
					embModel = filepath.Join(modelsDir, "diarization", e.Name())
					break
				}
			}
		}
	}

	return segModel, embModel, segModel != "" && embModel != ""
}

func fileExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}
