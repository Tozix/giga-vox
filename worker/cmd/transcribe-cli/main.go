package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"math"
	"os"
	"syscall"
	"time"

	"github.com/tozix/giga-vox/worker/internal/asr"
	"github.com/tozix/giga-vox/worker/internal/config"
	"github.com/tozix/giga-vox/worker/internal/diarization"
	"github.com/tozix/giga-vox/worker/internal/pipeline"
	"github.com/tozix/giga-vox/worker/internal/resources"
	"github.com/tozix/giga-vox/worker/internal/ws"
)

type cliOutput struct {
	AudioPath       string               `json:"audio_path"`
	DurationSec     float64              `json:"duration_sec"`
	WallTimeSec     float64              `json:"wall_time_sec"`
	CPUTimeSec      float64              `json:"cpu_time_sec"`
	RTF             float64              `json:"rtf"`
	PeakRSSMB       float64              `json:"peak_rss_mb"`
	OnnxThreads     int                  `json:"onnx_threads"`
	ModelRequested  string               `json:"model_requested"`
	ModelResolved   string               `json:"model_resolved"`
	PunctuationMode string               `json:"punctuation_mode"`
	Diarization     bool                 `json:"diarization"`
	TranscriptText  string               `json:"transcript_text"`
	Segments        []ws.TranscriptSegment `json:"segments"`
	ExtendedResult  ws.ExtendedResult    `json:"extended_result"`
}

func main() {
	var (
		audioPath   = flag.String("audio", "", "Path to input audio file (required)")
		model       = flag.String("model", "", "ASR model name (default from MODEL_TYPE / v4_rnnt)")
		punctuation = flag.String("punctuation", "basic", "Punctuation mode: basic | pro | e2e | none")
		diarize     = flag.Bool("diarization", false, "Enable speaker diarization (requires diarization build + models)")
		speakerMode = flag.String("speaker-mode", "fixed_2", "Speaker mode: fixed_2 | auto")
		numSpeakers = flag.Int("num-speakers", 0, "Explicit speaker count (0 = auto/speaker-mode)")
		modelsDir   = flag.String("models-dir", "", "Override MODELS_DIR")
		envFile     = flag.String("env-file", ".env", "Optional .env file for resource limits")
		jsonOut     = flag.Bool("json", false, "Print full result as JSON")
	)
	flag.Parse()

	if *audioPath == "" {
		fmt.Fprintln(os.Stderr, "Usage: transcribe-cli --audio <path> [--model v4_rnnt] [--punctuation basic|none] [--diarization] [--json]")
		flag.PrintDefaults()
		os.Exit(2)
	}

	if *envFile != "" {
		_ = config.LoadDotEnv(*envFile)
	}

	// CLI runs locally without requiring Master NODE_TOKEN even inside Docker.
	cfg, err := config.LoadWithOptions(config.Options{
		Getenv: func(k string) string {
			if k == "ENVIRONMENT" || k == "NODE_ENV" {
				return "development"
			}
			if k == "MODELS_DIR" && *modelsDir != "" {
				return *modelsDir
			}
			if k == "DIARIZATION_ENABLED" && *diarize {
				return "true"
			}
			return os.Getenv(k)
		},
		InDocker: func() bool { return false },
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "configuration error: %v\n", err)
		os.Exit(1)
	}

	logLevel := cfg.ParseSlogLevel()
	if *jsonOut {
		logLevel = slog.LevelError
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: logLevel}))

	resources.ApplyLimits(cfg, logger)

	vad, err := asr.NewVAD(cfg, logger)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to load VAD: %v\n", err)
		os.Exit(1)
	}
	defer vad.Close()

	asrEngine, err := asr.NewEngine(cfg, logger)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to load ASR engine: %v\n", err)
		os.Exit(1)
	}
	defer asrEngine.Close()

	diarizer := diarization.New(cfg, logger)
	defer diarizer.Close()

	if *diarize && !diarizer.Available() {
		fmt.Fprintf(os.Stderr, "diarization requested but unavailable (%s)\n", diarizer.Reason())
		os.Exit(1)
	}

	executor := pipeline.NewExecutor(cfg, nil, vad, asrEngine, diarizer, logger)

	var numSpPtr *int
	if *numSpeakers > 0 {
		v := *numSpeakers
		numSpPtr = &v
	}

	ctx, cancel := context.WithTimeout(context.Background(), cfg.TaskTimeout())
	defer cancel()

	var usageStart syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &usageStart)
	wallStart := time.Now()

	res, err := executor.Execute(ctx, pipeline.TaskRequest{
		TaskID:             "cli",
		LocalFilePath:      *audioPath,
		Model:              *model,
		PunctuationMode:    *punctuation,
		DiarizationEnabled: *diarize,
		SpeakerMode:        *speakerMode,
		NumSpeakers:        numSpPtr,
	}, nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "transcription failed: %v\n", err)
		os.Exit(1)
	}

	wallSec := time.Since(wallStart).Seconds()
	var usageEnd syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &usageEnd)

	cpuSec := timevalSec(usageEnd.Utime) + timevalSec(usageEnd.Stime) - (timevalSec(usageStart.Utime) + timevalSec(usageStart.Stime))
	peakRSSMB := float64(usageEnd.Maxrss) / 1024.0 // Linux Maxrss is in KiB
	if rssBytes, err := resources.ReadRSSBytes(); err == nil {
		curMB := float64(rssBytes) / (1024.0 * 1024.0)
		if curMB > peakRSSMB {
			peakRSSMB = curMB
		}
	}

	rtf := 0.0
	if res.DurationSeconds > 0 {
		rtf = wallSec / res.DurationSeconds
	}

	out := cliOutput{
		AudioPath:       *audioPath,
		DurationSec:     round3(res.DurationSeconds),
		WallTimeSec:     round3(wallSec),
		CPUTimeSec:      round3(cpuSec),
		RTF:             round3(rtf),
		PeakRSSMB:       math.Round(peakRSSMB*10) / 10,
		OnnxThreads:     cfg.OnnxNumThreads,
		ModelRequested:  res.ExtendedResult.ModelRequested,
		ModelResolved:   res.ExtendedResult.ModelResolved,
		PunctuationMode: res.ExtendedResult.PunctuationMode,
		Diarization:     *diarize,
		TranscriptText:  res.TranscriptText,
		Segments:        res.ExtendedResult.Segments,
		ExtendedResult:  res.ExtendedResult,
	}

	if *jsonOut {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		enc.SetEscapeHTML(false)
		if err := enc.Encode(out); err != nil {
			fmt.Fprintf(os.Stderr, "encode json: %v\n", err)
			os.Exit(1)
		}
		return
	}

	fmt.Printf("Audio:        %s (%.2fs)\n", out.AudioPath, out.DurationSec)
	fmt.Printf("Model:        %s (requested: %s, punctuation: %s)\n", out.ModelResolved, out.ModelRequested, out.PunctuationMode)
	fmt.Printf("Performance:  wall=%.3fs  cpu=%.3fs  RTF=%.3fx  peak_rss=%.1fMB  onnx_threads=%d\n",
		out.WallTimeSec, out.CPUTimeSec, out.RTF, out.PeakRSSMB, out.OnnxThreads)
	fmt.Printf("Segments:     %d\n\n", len(out.Segments))
	if out.ExtendedResult.SpeakerTextWithTimestamps != "" {
		fmt.Println(out.ExtendedResult.SpeakerTextWithTimestamps)
		fmt.Println()
	}
	fmt.Println("--- Transcript ---")
	fmt.Println(out.TranscriptText)
}

func timevalSec(tv syscall.Timeval) float64 {
	return float64(tv.Sec) + float64(tv.Usec)/1e6
}

func round3(v float64) float64 {
	return math.Round(v*1000) / 1000
}
