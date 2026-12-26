package asr

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	sherpa "github.com/k2-fsa/sherpa-onnx-go/v2/sherpa_onnx"

	"github.com/tozix/giga-vox/worker/internal/audio"
	"github.com/tozix/giga-vox/worker/internal/config"
)

const (
	ModelV4RNNT = "v4_rnnt"
	ModelV4CTC  = "v4_ctc"
)

var (
	legacyRNNTAliases = map[string]struct{}{
		"v3_e2e_rnnt":          {},
		"v3_rnnt":              {},
		"v2_rnnt":              {},
		"rnnt":                 {},
		"e2e_rnnt":             {},
		"multilingual_v2_rnnt": {},
	}
	legacyCTCAliases = map[string]struct{}{
		"v3_e2e_ctc": {},
		"v3_ctc":     {},
		"v2_ctc":     {},
		"ctc":        {},
		"e2e_ctc":    {},
	}
)

// TransducerFiles holds paths for a NeMo RNN-T transducer model.
type TransducerFiles struct {
	Encoder string
	Decoder string
	Joiner  string
	Tokens  string
}

// CTCFiles holds paths for a NeMo CTC model.
type CTCFiles struct {
	Model  string
	Tokens string
}

// Engine manages loaded sherpa-onnx offline recognizers (GigaAM v4 RNN-T and optional CTC).
type Engine struct {
	mu           sync.RWMutex
	recognizers  map[string]*sherpa.OfflineRecognizer
	defaultModel string
	models       []string
	logger       *slog.Logger
}

// NewEngine discovers and loads GigaAM v4 ONNX models from cfg.ModelsDir on CPU.
func NewEngine(cfg *config.Config, logger *slog.Logger) (*Engine, error) {
	if logger == nil {
		logger = slog.Default()
	}

	eng := &Engine{
		recognizers: make(map[string]*sherpa.OfflineRecognizer),
		logger:      logger,
	}

	// 1. Discover and load v4_rnnt (primary/default).
	if files, ok := DiscoverTransducerFiles(cfg.ModelsDir); ok {
		recCfg := &sherpa.OfflineRecognizerConfig{
			FeatConfig: sherpa.FeatureConfig{
				SampleRate: audio.TargetSampleRate,
				FeatureDim: 64,
			},
			ModelConfig: sherpa.OfflineModelConfig{
				Transducer: sherpa.OfflineTransducerModelConfig{
					Encoder: files.Encoder,
					Decoder: files.Decoder,
					Joiner:  files.Joiner,
				},
				Tokens:     files.Tokens,
				NumThreads: cfg.OnnxNumThreads,
				Provider:   "cpu",
				ModelType:  "nemo_transducer",
				Debug:      0,
			},
			DecodingMethod: "greedy_search",
		}
		rec := sherpa.NewOfflineRecognizer(recCfg)
		if rec == nil {
			return nil, fmt.Errorf("failed to initialize GigaAM %s recognizer from %s", ModelV4RNNT, filepath.Dir(files.Encoder))
		}
		eng.recognizers[ModelV4RNNT] = rec
		eng.models = append(eng.models, ModelV4RNNT)
		logger.Info("ASR model loaded",
			"model", ModelV4RNNT,
			"encoder", files.Encoder,
			"decoder", files.Decoder,
			"joiner", files.Joiner,
			"onnx_threads", cfg.OnnxNumThreads,
		)
	}

	// 2. Discover and load optional v4_ctc if mounted on disk.
	if files, ok := DiscoverCTCFiles(cfg.ModelsDir); ok {
		recCfg := &sherpa.OfflineRecognizerConfig{
			FeatConfig: sherpa.FeatureConfig{
				SampleRate: audio.TargetSampleRate,
				FeatureDim: 64,
			},
			ModelConfig: sherpa.OfflineModelConfig{
				NemoCTC: sherpa.OfflineNemoEncDecCtcModelConfig{
					Model: files.Model,
				},
				Tokens:     files.Tokens,
				NumThreads: cfg.OnnxNumThreads,
				Provider:   "cpu",
				ModelType:  "nemo_ctc",
				Debug:      0,
			},
			DecodingMethod: "greedy_search",
		}
		rec := sherpa.NewOfflineRecognizer(recCfg)
		if rec == nil {
			eng.Close()
			return nil, fmt.Errorf("failed to initialize GigaAM %s recognizer from %s", ModelV4CTC, filepath.Dir(files.Model))
		}
		eng.recognizers[ModelV4CTC] = rec
		eng.models = append(eng.models, ModelV4CTC)
		logger.Info("ASR model loaded",
			"model", ModelV4CTC,
			"path", files.Model,
			"onnx_threads", cfg.OnnxNumThreads,
		)
	}

	if len(eng.models) == 0 {
		return nil, fmt.Errorf("no GigaAM v4 ONNX models found in %s (run download-models first)", cfg.ModelsDir)
	}

	resolvedDefault, _, warn := ResolveModel(cfg.ModelType, eng.models)
	if warn != "" {
		logger.Warn("default MODEL_TYPE mapped", "requested", cfg.ModelType, "resolved", resolvedDefault, "reason", warn)
	}
	eng.defaultModel = resolvedDefault
	return eng, nil
}

// Close releases all loaded native recognizers.
func (e *Engine) Close() {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	for name, rec := range e.recognizers {
		if rec != nil {
			sherpa.DeleteOfflineRecognizer(rec)
		}
		delete(e.recognizers, name)
	}
}

// AvailableModels returns a copy of loaded model identifiers.
func (e *Engine) AvailableModels() []string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return slices.Clone(e.models)
}

// DefaultModel returns the resolved default model identifier.
func (e *Engine) DefaultModel() string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.defaultModel
}

// ResolveModel maps a requested model name (including legacy v2/v3 aliases) to an available model.
// Returns (resolvedModel, isLegacyOrFallback, warningMessage).
func ResolveModel(requested string, available []string) (string, bool, string) {
	if len(available) == 0 {
		return ModelV4RNNT, false, ""
	}
	has := func(m string) bool {
		return slices.Contains(available, m)
	}
	fallback := available[0]
	if has(ModelV4RNNT) {
		fallback = ModelV4RNNT
	}

	req := strings.ToLower(strings.TrimSpace(requested))
	if req == "" {
		return fallback, false, ""
	}

	if has(req) {
		return req, false, ""
	}

	if req == ModelV4CTC {
		return fallback, true, fmt.Sprintf("requested model %q is not installed; falling back to %q", requested, fallback)
	}
	if req == ModelV4RNNT {
		return fallback, true, fmt.Sprintf("requested model %q is not installed; falling back to %q", requested, fallback)
	}

	if _, ok := legacyCTCAliases[req]; ok {
		if has(ModelV4CTC) {
			return ModelV4CTC, true, fmt.Sprintf("legacy CTC model %q mapped to %q", requested, ModelV4CTC)
		}
		return fallback, true, fmt.Sprintf("legacy CTC model %q mapped to %q", requested, fallback)
	}

	if _, ok := legacyRNNTAliases[req]; ok {
		return fallback, true, fmt.Sprintf("legacy model %q mapped to %q", requested, fallback)
	}

	return fallback, true, fmt.Sprintf("unknown model %q mapped to %q", requested, fallback)
}

// Recognize decodes a single speech segment and returns raw GigaAM output text and the resolved model ID.
func (e *Engine) Recognize(requestedModel string, samples []float32, sampleRate int) (string, string, error) {
	e.mu.RLock()
	resolved, aliased, warn := ResolveModel(requestedModel, e.models)
	rec := e.recognizers[resolved]
	e.mu.RUnlock()

	if aliased && warn != "" {
		e.logger.Warn("ASR model alias applied",
			"model_requested", requestedModel,
			"model_resolved", resolved,
			"detail", warn,
		)
	}

	if len(samples) == 0 {
		return "", resolved, nil
	}
	if rec == nil {
		return "", resolved, errors.New("ASR recognizer is not initialized")
	}

	stream := sherpa.NewOfflineStream(rec)
	if stream == nil {
		return "", resolved, errors.New("failed to allocate sherpa OfflineStream")
	}
	defer sherpa.DeleteOfflineStream(stream)

	stream.AcceptWaveform(sampleRate, samples)
	rec.Decode(stream)
	res := stream.GetResult()
	if res == nil {
		return "", resolved, nil
	}
	return NormalizeWhitespace(res.Text), resolved, nil
}

// DiscoverTransducerFiles locates GigaAM RNN-T ONNX files (preferring INT8 encoder).
func DiscoverTransducerFiles(modelsDir string) (TransducerFiles, bool) {
	candidates := candidateDirs(modelsDir, []string{"gigaam-v4-rnnt", "gigaam-v4", "v4_rnnt"}, "transducer")
	for _, dir := range candidates {
		enc := firstExisting(dir, "encoder.int8.onnx", "encoder.onnx")
		dec := firstExisting(dir, "decoder.onnx", "decoder.int8.onnx")
		joi := firstExisting(dir, "joiner.onnx", "joiner.int8.onnx")
		tok := firstExisting(dir, "tokens.txt")
		if enc != "" && dec != "" && joi != "" && tok != "" {
			return TransducerFiles{
				Encoder: enc,
				Decoder: dec,
				Joiner:  joi,
				Tokens:  tok,
			}, true
		}
	}
	return TransducerFiles{}, false
}

// DiscoverCTCFiles locates optional GigaAM CTC ONNX files.
func DiscoverCTCFiles(modelsDir string) (CTCFiles, bool) {
	candidates := candidateDirs(modelsDir, []string{"gigaam-v4-ctc", "v4_ctc"}, "ctc")
	for _, dir := range candidates {
		model := firstExisting(dir, "model.int8.onnx", "model.onnx")
		tok := firstExisting(dir, "tokens.txt")
		if model != "" && tok != "" {
			return CTCFiles{
				Model:  model,
				Tokens: tok,
			}, true
		}
	}
	return CTCFiles{}, false
}

func candidateDirs(root string, preferred []string, substring string) []string {
	dirs := make([]string, 0, len(preferred)+4)
	for _, name := range preferred {
		dirs = append(dirs, filepath.Join(root, name))
	}
	if entries, err := os.ReadDir(root); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			lower := strings.ToLower(entry.Name())
			if strings.Contains(lower, substring) && strings.Contains(lower, "giga") {
				dirs = append(dirs, filepath.Join(root, entry.Name()))
			}
		}
	}
	dirs = append(dirs, root)
	return dirs
}

func firstExisting(dir string, names ...string) string {
	for _, name := range names {
		p := filepath.Join(dir, name)
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}
