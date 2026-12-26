package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/tozix/giga-vox/worker/internal/asr"
	"github.com/tozix/giga-vox/worker/internal/audio"
	"github.com/tozix/giga-vox/worker/internal/config"
	"github.com/tozix/giga-vox/worker/internal/diarization"
	"github.com/tozix/giga-vox/worker/internal/pipeline"
	"github.com/tozix/giga-vox/worker/internal/resources"
	"github.com/tozix/giga-vox/worker/internal/ws"
)

func main() {
	_ = config.LoadDotEnv(".env")

	cfg, err := config.Load()
	if err != nil {
		slog.New(slog.NewJSONHandler(os.Stderr, nil)).Error("worker configuration error", "error", err)
		os.Exit(1)
	}

	logger := cfg.NewLogger()
	slog.SetDefault(logger)

	logger.Info("starting giga-vox Go CPU worker",
		"version", config.WorkerVersion,
		"node_id", cfg.NodeID,
		"environment", cfg.Environment,
		"models_dir", cfg.ModelsDir,
	)

	resources.ApplyLimits(cfg, logger)

	vad, err := asr.NewVAD(cfg, logger)
	if err != nil {
		logger.Error("failed to initialize VAD", "error", err)
		os.Exit(1)
	}
	defer vad.Close()

	asrEngine, err := asr.NewEngine(cfg, logger)
	if err != nil {
		logger.Error("failed to initialize ASR engine", "error", err)
		os.Exit(1)
	}
	defer asrEngine.Close()

	diarizer := diarization.New(cfg, logger)
	defer diarizer.Close()

	downloader := audio.NewDownloader(audio.DownloaderConfig{
		AllowPrivate: cfg.AudioURLAllowPrivate,
		AllowedHosts: cfg.AudioURLAllowedHosts,
		MasterHosts:  cfg.MasterHosts(),
		NodeToken:    cfg.NodeToken,
		MaxBytes:     cfg.MaxAudioDownloadBytes(),
		Timeout:      cfg.AudioDownloadTimeout(),
	})

	executor := pipeline.NewExecutor(cfg, downloader, vad, asrEngine, diarizer, logger)
	admission := resources.NewAdmissionController(cfg)
	caps := executor.Capabilities()

	logger.Info("worker capabilities ready",
		"models", caps.Models,
		"default_model", caps.DefaultModel,
		"diarization", caps.Diarization,
		"diarization_build", caps.DiarizationBuild,
		"diarization_enabled", caps.DiarizationEnabled,
		"diarization_reason", caps.DiarizationReason,
		"voiceprints", caps.Voiceprints,
		"max_concurrent_jobs", caps.MaxConcurrentJobs,
	)

	wsCtx, cancelWS := context.WithCancel(context.Background())
	defer cancelWS()

	taskBaseCtx, cancelTasks := context.WithCancel(context.Background())
	defer cancelTasks()

	var activeWG sync.WaitGroup
	var wsClient *ws.Client

	onOffer := func(offer ws.TaskOfferPayload) {
		admitted, reason := admission.TryAdmit(offer.TaskID, offer.DiarizationEnabled, diarizer.Available())
		if !admitted {
			logger.Info("rejecting task offer",
				"task_id", offer.TaskID,
				"reason", reason,
				"diarization_requested", offer.DiarizationEnabled,
			)
			rejCtx, cancel := context.WithTimeout(wsCtx, 10*time.Second)
			_ = wsClient.SendTaskReject(rejCtx, offer.TaskID, reason)
			cancel()
			return
		}

		activeWG.Add(1)
		defer activeWG.Done()
		defer admission.Release(offer.TaskID)

		acceptCtx, cancelAccept := context.WithTimeout(wsCtx, 10*time.Second)
		if err := wsClient.SendTaskAccept(acceptCtx, offer.TaskID); err != nil {
			cancelAccept()
			logger.Warn("failed to send task_accept", "task_id", offer.TaskID, "error", err)
			return
		}
		cancelAccept()

		logger.Info("accepted task offer",
			"task_id", offer.TaskID,
			"model", offer.Model,
			"punctuation_mode", offer.PunctuationMode,
			"diarization_enabled", offer.DiarizationEnabled,
			"attempt", offer.Attempt,
		)

		taskCtx, cancelTask := context.WithTimeout(taskBaseCtx, cfg.TaskTimeout())
		defer cancelTask()

		req := pipeline.TaskRequest{
			TaskID:             offer.TaskID,
			AudioURL:           offer.AudioURL,
			AuthRequired:       offer.AuthRequired,
			Model:              offer.Model,
			PunctuationMode:    offer.PunctuationMode,
			DiarizationEnabled: offer.DiarizationEnabled,
			SpeakerMode:        offer.SpeakerMode,
			NumSpeakers:        offer.NumSpeakers,
			MaxSpeakers:        offer.MaxSpeakers,
		}

		result, execErr := executor.Execute(taskCtx, req, func(stage string, pct float64, dur *float64) {
			wsClient.SendTaskProgress(taskBaseCtx, ws.TaskProgressPayload{
				TaskID:          offer.TaskID,
				ProgressPct:     pct,
				Stage:           stage,
				DurationSeconds: dur,
			})
		})

		if execErr != nil {
			code, retryable := pipeline.ClassifyError(execErr)
			logger.Error("task execution failed",
				"task_id", offer.TaskID,
				"code", code,
				"retryable", retryable,
				"error", execErr,
			)
			_ = wsClient.SendTaskFailed(context.Background(), ws.TaskFailedPayload{
				TaskID:    offer.TaskID,
				Error:     execErr.Error(),
				Code:      code,
				Retryable: retryable,
			})
			return
		}

		logger.Info("task completed",
			"task_id", offer.TaskID,
			"duration_sec", result.DurationSeconds,
			"processing_sec", result.ProcessingTime,
			"text_length", result.TextLength,
			"segments", len(result.ExtendedResult.Segments),
		)
		_ = wsClient.SendTaskResult(context.Background(), result)
	}

	wsClient = ws.NewClient(cfg, caps, admission, onOffer, logger)

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	wsDone := make(chan error, 1)
	go func() {
		wsDone <- wsClient.Run(wsCtx)
	}()

	select {
	case sig := <-sigCh:
		logger.Info("received shutdown signal; draining active tasks",
			"signal", sig.String(),
			"active_jobs", admission.ActiveCount(),
			"shutdown_timeout_sec", cfg.ShutdownTimeoutSec,
		)
		admission.BeginShutdown()

		drainDone := make(chan struct{})
		go func() {
			activeWG.Wait()
			close(drainDone)
		}()

		select {
		case <-drainDone:
			logger.Info("all active tasks drained cleanly")
		case <-time.After(cfg.ShutdownTimeout()):
			logger.Warn("shutdown timeout reached; canceling remaining tasks",
				"remaining_jobs", admission.ActiveCount(),
			)
			cancelTasks()
			<-drainDone
		}

		wsClient.CloseGracefully()
		cancelWS()
		<-wsDone

	case err := <-wsDone:
		if err != nil && !errors.Is(err, context.Canceled) {
			logger.Error("WebSocket client exited unexpectedly", "error", err)
			os.Exit(1)
		}
	}

	logger.Info("worker exited cleanly")
}
