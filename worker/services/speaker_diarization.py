from __future__ import annotations

import importlib.util
import math
import os
import platform
import random
import re
import shutil
import statistics
import time
import sys
import tempfile
import threading
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
from pydub import AudioSegment
from sklearn.metrics.pairwise import cosine_similarity

from config.config import Config
from logger import NestLogger
from services.audio_utils import _is_already_16k_mono_wav_fast
from services.vad_service import VadService


def _load_audio_pydub(audio_path: str) -> AudioSegment:
    """Загрузка через pydub (как сейчас)."""
    return AudioSegment.from_file(audio_path)


def _module_is_available(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except ModuleNotFoundError:
        return False
    except ImportError:
        return False
    except ValueError:
        return module_name in sys.modules


def _prepare_wav_mono_pydub(
    audio_path: str, out_path: str, normalize_peak: bool = False
) -> None:
    """Конвертация в 16 kHz mono 16-bit WAV через pydub."""
    audio = _load_audio_pydub(audio_path)
    audio = audio.set_frame_rate(16000).set_channels(1).set_sample_width(2)
    if normalize_peak and len(audio):
        peak = audio.max
        if peak and peak > 0:
            # пиковая нормализация к ~-1 dB (цель 0.9 от полной шкалы)
            target = 0.9 * (2**15 - 1)
            import math

            gain_db = 20 * math.log10(target / peak)
            audio = audio.apply_gain(gain_db)
    audio.export(out_path, format="wav")


def _prepare_wav_mono_librosa(
    audio_path: str,
    out_path: str,
    normalize_peak: bool = False,
    preprocessing_profile: str = "minimal",
) -> None:
    """Конвертация в 16 kHz mono 16-bit WAV через torchaudio (качественный ресэмплинг).
    Название сохранено для совместимости."""
    try:
        import torchaudio
        import torchaudio.functional as F
        import torch
    except ImportError:
        _prepare_wav_mono_pydub(audio_path, out_path, normalize_peak)
        return

    waveform, sr = torchaudio.load(audio_path)  # [channels, time]
    if waveform.size(0) > 1:
        waveform = waveform.mean(dim=0, keepdim=True)

    if sr != 16000:
        waveform = F.resample(waveform, sr, 16000)

    if preprocessing_profile == "telephony":
        try:
            waveform = F.highpass_biquad(waveform, 16000, 300.0)
        except Exception:
            pass

    y = waveform.squeeze(0).numpy()
    if normalize_peak and y.size:
        peak = np.abs(y).max()
        if peak > 1e-10:
            y = y * (0.9 / peak)

    y_int16 = (np.clip(y, -1.0, 1.0) * 32767).astype(np.int16)
    # Экспорт через pydub, чтобы WAV был совместим с senko (как в pydub-сценарии)
    raw = y_int16.tobytes()
    seg = AudioSegment(data=raw, sample_width=2, frame_rate=16000, channels=1)
    seg.export(out_path, format="wav")


class SpeakerDiarizationService:
    _BACKEND_ALIASES = {
        "senko": "senko",
        "wespeaker": "wespeaker",
        "pyannote-rs": "pyannote_rs",
        "pyannote_rs": "pyannote_rs",
        "pyannote-rs-fast": "pyannote_rs",
        "pyannote_rs_fast": "pyannote_rs",
        "onnx_diarization": "pyannote_rs",
        "pyannote.audio": "pyannote_audio",
        "pyannote_audio": "pyannote_audio",
        "community-1": "pyannote_audio",
        "community_1": "pyannote_audio",
        "auto": "auto",
    }

    PROFILES = {
        "accuracy_cpu": {
            "x86_64": ["senko", "wespeaker", "pyannote_rs"],
            "arm64": ["senko", "wespeaker", "pyannote_rs"],
            "gpu": ["senko", "wespeaker", "pyannote_rs"],
        },
        "balanced_cpu": {
            "x86_64": ["senko", "wespeaker", "pyannote_rs"],
            "arm64": ["senko", "wespeaker", "pyannote_rs"],
            "gpu": ["senko", "wespeaker", "pyannote_rs"],
        },
        "fast_cpu": {
            "x86_64": ["pyannote_rs", "senko", "wespeaker"],
            "arm64": ["senko", "pyannote_rs", "wespeaker"],
            "gpu": ["pyannote_rs", "senko", "wespeaker"],
        },
    }

    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="SpeakerDiarizationService",
            level=config.LOG_LEVEL,
            context="Diarization",
        )
        self.max_speakers = int(getattr(config, "DIARIZATION_MAX_SPEAKERS", 6))
        requested_backend = getattr(config, "DIARIZATION_BACKEND", "senko")
        self.backend = self._normalize_backend_name(str(requested_backend))
        self.senko_diarizer = None
        self.wespeaker_service = None
        self.pyannote_rs_service = None
        self.pyannote_audio_service = None
        self.vad_service = VadService(config=config, logger=self.logger)
        self._backend_init_lock = threading.Lock()
        self._last_debug_lock = threading.Lock()
        self._last_diarization_debug: Dict[str, Any] = {}
        self._last_backend_hints: Dict[str, Any] = {}
        # Set by diarize()/_diarize_auto() from audio_profile.telephony_like so
        # assign_speakers_to_asr_segments() applies telephony-loose split
        # thresholds even when PREPROCESSING_PROFILE is left at 'minimal'.
        # Without it any 8 kHz narrowband call silently keeps conservative
        # thresholds (min_secondary_sec 1.2s) and merges short client replies
        # into operator turns — exactly the residual failure pattern we measured.
        self._effective_telephony: bool = False
        self._init_backend()

    def diarize(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        if self.backend == "auto":
            return self._diarize_auto(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
            )
        audio_profile = self._build_audio_profile(audio_path)
        self._effective_telephony = bool(audio_profile.get("telephony_like"))
        runtime_profile = self._build_runtime_profile()
        selected_backend = self.backend
        candidate_scores: List[Dict[str, Any]] = []
        probe_selection: Dict[str, Any] = {}

        if (
            self.backend == "pyannote_rs"
            and self._get_diarization_profile() != "fast_cpu"
        ):
            probe_candidates = ["pyannote_rs", "senko", "wespeaker"]
            probe_result = self._select_backend_by_probes(
                audio_path=audio_path,
                candidates=probe_candidates,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
                audio_profile=audio_profile,
                runtime_profile=runtime_profile,
            )
            if probe_result is not None:
                selected_backend = str(
                    probe_result.get("selected_backend") or self.backend
                )
                candidate_scores = list(probe_result.get("candidate_scores") or [])
                probe_selection = dict(probe_result.get("probe_selection") or {})
                self.logger.info(
                    "Probe selected backend=%s for requested=%s (%s)",
                    selected_backend,
                    self.backend,
                    probe_selection.get("decision", "no-decision"),
                )

        started_at = time.perf_counter()
        segments = self._diarize_via_backend(
            backend=selected_backend,
            audio_path=audio_path,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
        )
        elapsed = time.perf_counter() - started_at
        metrics = self._collect_diarization_metrics(
            segments=segments,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
            audio_profile=audio_profile,
        )
        if candidate_scores:
            updated = False
            for item in candidate_scores:
                if str(item.get("backend")) == selected_backend:
                    item["score"] = metrics["score"]
                    item["metrics"] = metrics
                    item["segments"] = len(segments)
                    item["full_time_sec"] = round(elapsed, 3)
                    item["selected"] = True
                    updated = True
                    break
            if not updated:
                candidate_scores.append(
                    {
                        "backend": selected_backend,
                        "score": metrics["score"],
                        "metrics": metrics,
                        "segments": len(segments),
                        "time_sec": round(elapsed, 3),
                        "selected": True,
                    }
                )
        else:
            candidate_scores = [
                {
                    "backend": selected_backend,
                    "score": metrics["score"],
                    "metrics": metrics,
                    "segments": len(segments),
                    "time_sec": round(elapsed, 3),
                    "selected": True,
                }
            ]
        selected_hints = dict(self._last_backend_hints)

        availability = runtime_profile.get("availability", {})
        pyannote_rs_low_switch = (
            selected_backend == "pyannote_rs"
            and speaker_mode == "fixed_2"
            and float(metrics.get("switches_per_min", 0.0)) < 6.0
        )
        should_try_fallback = (
            selected_backend == "pyannote_rs"
            and self._get_diarization_profile() != "fast_cpu"
            and (
                pyannote_rs_low_switch
                or not self._check_diarization_quality(
                    segments,
                    speaker_mode,
                    num_speakers,
                    max_speakers,
                )
            )
        )
        if should_try_fallback:
            fallback_backend = "wespeaker"
            fallback_availability = availability.get(
                fallback_backend,
                {"available": False, "reason": "недоступен"},
            )
            if fallback_availability.get("available", False):
                self.logger.info(
                    "Explicit backend pyannote_rs scored %.3f (switches/min=%.2f), trying %s fallback",
                    float(metrics.get("score", 0.0)),
                    float(metrics.get("switches_per_min", 0.0)),
                    fallback_backend,
                )
                fallback_started_at = time.perf_counter()
                try:
                    fallback_segments = self._diarize_via_backend(
                        backend=fallback_backend,
                        audio_path=audio_path,
                        speaker_mode=speaker_mode,
                        num_speakers=num_speakers,
                        max_speakers=max_speakers,
                    )
                    fallback_elapsed = time.perf_counter() - fallback_started_at
                    fallback_metrics = self._collect_diarization_metrics(
                        segments=fallback_segments,
                        speaker_mode=speaker_mode,
                        num_speakers=num_speakers,
                        max_speakers=max_speakers,
                        audio_profile=None,
                    )
                    candidate_scores.append(
                        {
                            "backend": fallback_backend,
                            "score": fallback_metrics["score"],
                            "metrics": fallback_metrics,
                            "segments": len(fallback_segments),
                            "time_sec": round(fallback_elapsed, 3),
                        }
                    )

                    fallback_more_conversational = (
                        float(fallback_metrics.get("switches_per_min", 0.0))
                        > float(metrics.get("switches_per_min", 0.0)) + 2.0
                    )
                    prefer_fallback = pyannote_rs_low_switch

                    if (
                        prefer_fallback
                        or fallback_more_conversational
                        or (
                            float(fallback_metrics.get("score", 0.0))
                            > float(metrics.get("score", 0.0)) + 0.03
                        )
                    ):
                        previous_score = float(metrics.get("score", 0.0))
                        previous_switches = float(metrics.get("switches_per_min", 0.0))
                        selected_backend = fallback_backend
                        segments = fallback_segments
                        metrics = fallback_metrics
                        selected_hints = dict(self._last_backend_hints)
                        self.logger.info(
                            "Quality fallback selected backend=%s (score %.3f -> %.3f, switches/min %.2f -> %.2f)",
                            fallback_backend,
                            previous_score,
                            float(fallback_metrics.get("score", 0.0)),
                            previous_switches,
                            float(fallback_metrics.get("switches_per_min", 0.0)),
                        )
                    else:
                        self._set_backend_hints(selected_hints)
                except Exception as exc:
                    fallback_elapsed = time.perf_counter() - fallback_started_at
                    candidate_scores.append(
                        {
                            "backend": fallback_backend,
                            "score": 0.0,
                            "metrics": {},
                            "segments": 0,
                            "time_sec": round(fallback_elapsed, 3),
                            "error": str(exc),
                        }
                    )
                    self._set_backend_hints(selected_hints)
                    self.logger.warn(
                        "Quality fallback backend=%s failed: %s",
                        fallback_backend,
                        exc,
                    )
            else:
                candidate_scores.append(
                    {
                        "backend": fallback_backend,
                        "score": 0.0,
                        "metrics": {},
                        "segments": 0,
                        "skipped": True,
                        "reason": fallback_availability.get("reason", "недоступен"),
                    }
                )

        self._set_backend_hints(selected_hints)
        self._set_last_diarization_debug(
            {
                "backend": self.backend,
                "selected_backend": selected_backend,
                "candidate_scores": candidate_scores,
                "backend_hints": selected_hints,
                "runtime_profile": runtime_profile,
                "audio_profile": audio_profile,
                "probe_selection": probe_selection,
                "canary": {
                    "pct": int(getattr(self.config, "DIARIZATION_CANARY_PCT", 0)),
                    "profile": str(
                        getattr(self.config, "DIARIZATION_CANARY_PROFILE", "")
                    ),
                    "min_score": float(
                        getattr(self.config, "DIARIZATION_CANARY_MIN_SCORE", 0.65)
                    ),
                },
            }
        )
        return segments

    def get_last_diarization_debug(self) -> Dict[str, Any]:
        with self._last_debug_lock:
            return dict(self._last_diarization_debug)

    def get_last_exclusive_segments(self) -> List[Dict[str, Any]]:
        if self.pyannote_audio_service is not None and hasattr(
            self.pyannote_audio_service, "get_exclusive_segments"
        ):
            with self._last_debug_lock:
                selected = self._last_diarization_debug.get("selected_backend")
            if selected == "pyannote_audio":
                return self.pyannote_audio_service.get_exclusive_segments()
        return []

    def get_pyannote_audio_diagnostics(self) -> Dict[str, Any]:
        if self.pyannote_audio_service is not None and hasattr(
            self.pyannote_audio_service, "get_diagnostics"
        ):
            return self.pyannote_audio_service.get_diagnostics()
        return {}

    def _diarize_auto(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        audio_profile = self._build_audio_profile(audio_path)
        self._effective_telephony = bool(audio_profile.get("telephony_like"))
        runtime_profile = self._build_runtime_profile()
        candidates = self._rank_auto_candidates(audio_profile, runtime_profile)
        score_target = float(
            getattr(self.config, "DIARIZATION_AUTO_SCORE_TARGET", 0.78)
        )

        best_segments: List[Dict[str, Any]] = []
        best_score = -1.0
        selected_backend: Optional[str] = None
        candidate_scores: List[Dict[str, Any]] = []

        probe_result = self._select_backend_by_probes(
            audio_path=audio_path,
            candidates=candidates,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
            audio_profile=audio_profile,
            runtime_profile=runtime_profile,
        )
        if probe_result is not None:
            selected_backend = str(probe_result.get("selected_backend") or "") or None
            candidate_scores = list(probe_result.get("candidate_scores") or [])
            probe_selection = dict(probe_result.get("probe_selection") or {})
            if selected_backend:
                self.logger.info(
                    "Auto probe selected backend=%s (%s)",
                    selected_backend,
                    probe_selection.get("decision", "no-decision"),
                )
                started_at = time.perf_counter()
                segments = self._diarize_via_backend(
                    backend=selected_backend,
                    audio_path=audio_path,
                    speaker_mode=speaker_mode,
                    num_speakers=num_speakers,
                    max_speakers=max_speakers,
                    skip_refinement=selected_backend != "senko",
                )
                elapsed = time.perf_counter() - started_at
                metrics = self._collect_diarization_metrics(
                    segments=segments,
                    speaker_mode=speaker_mode,
                    num_speakers=num_speakers,
                    max_speakers=max_speakers,
                    audio_profile=audio_profile,
                )
                updated = False
                for item in candidate_scores:
                    if str(item.get("backend")) == selected_backend:
                        item["score"] = metrics["score"]
                        item["metrics"] = metrics
                        item["segments"] = len(segments)
                        item["full_time_sec"] = round(elapsed, 3)
                        item["selected"] = True
                        updated = True
                        break
                if not updated:
                    candidate_scores.append(
                        {
                            "backend": selected_backend,
                            "score": metrics["score"],
                            "metrics": metrics,
                            "segments": len(segments),
                            "time_sec": round(elapsed, 3),
                            "selected": True,
                        }
                    )
                self._set_last_diarization_debug(
                    {
                        "backend": "auto",
                        "selected_backend": selected_backend,
                        "candidate_scores": candidate_scores,
                        "audio_profile": audio_profile,
                        "runtime_profile": runtime_profile,
                        "probe_selection": probe_selection,
                    }
                )
                return segments

        for backend in candidates:
            availability = runtime_profile.get("availability", {}).get(
                backend, {"available": True, "reason": ""}
            )
            if not availability.get("available", True):
                candidate_scores.append(
                    {
                        "backend": backend,
                        "score": 0.0,
                        "metrics": {},
                        "segments": 0,
                        "time_sec": 0.0,
                        "skipped": True,
                        "reason": availability.get("reason", "недоступен"),
                    }
                )
                continue

            t0 = time.perf_counter()
            try:
                segments = self._diarize_via_backend(
                    backend=backend,
                    audio_path=audio_path,
                    speaker_mode=speaker_mode,
                    num_speakers=num_speakers,
                    max_speakers=max_speakers,
                    skip_refinement=backend != "senko",
                )
            except Exception as exc:
                elapsed = time.perf_counter() - t0
                candidate_scores.append(
                    {
                        "backend": backend,
                        "score": 0.0,
                        "metrics": {},
                        "segments": 0,
                        "time_sec": round(elapsed, 3),
                        "error": str(exc),
                    }
                )
                self.logger.warn("Auto: backend=%s failed: %s", backend, exc)
                continue

            elapsed = time.perf_counter() - t0
            metrics = self._collect_diarization_metrics(
                segments=segments,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
                audio_profile=audio_profile,
            )
            score = float(metrics.get("score", 0.0))

            candidate_scores.append(
                {
                    "backend": backend,
                    "score": round(score, 4),
                    "metrics": metrics,
                    "segments": len(segments),
                    "time_sec": round(elapsed, 3),
                }
            )
            self.logger.info(
                "Auto: backend=%s score=%.3f segments=%d speakers=%d time=%.2fs",
                backend,
                score,
                len(segments),
                int(metrics.get("n_speakers", 0)),
                elapsed,
            )

            if segments and score > best_score:
                best_score = score
                best_segments = segments
                selected_backend = backend

            if segments and score >= score_target:
                self.logger.info(
                    "Auto: ранняя остановка на backend=%s (score=%.3f >= %.2f)",
                    backend,
                    score,
                    score_target,
                )
                break

        self._set_last_diarization_debug(
            {
                "backend": "auto",
                "selected_backend": selected_backend,
                "candidate_scores": candidate_scores,
                "audio_profile": audio_profile,
                "runtime_profile": runtime_profile,
            }
        )

        if best_segments:
            self.logger.info(
                "Auto: выбран backend=%s (score=%.3f)",
                selected_backend,
                max(best_score, 0.0),
            )
            return best_segments

        self.logger.warn("Auto: все backend-кандидаты вернули пустой результат")
        return []

    def _check_diarization_quality(
        self,
        segments: List[Dict[str, Any]],
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
    ) -> bool:
        metrics = self._collect_diarization_metrics(
            segments=segments,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
            audio_profile=None,
        )
        return float(metrics.get("score", 0.0)) >= float(
            getattr(self.config, "DIARIZATION_AUTO_SCORE_TARGET", 0.78)
        )

    @classmethod
    def _normalize_backend_name(cls, backend: str) -> str:
        key = backend.strip().lower()
        return cls._BACKEND_ALIASES.get(key, "senko")

    def _set_last_diarization_debug(self, payload: Dict[str, Any]) -> None:
        with self._last_debug_lock:
            self._last_diarization_debug = dict(payload)

    def _set_backend_hints(self, payload: Optional[Dict[str, Any]] = None) -> None:
        self._last_backend_hints = dict(payload or {})

    def _get_diarization_profile(self) -> str:
        return str(getattr(self.config, "DIARIZATION_PROFILE", "auto")).strip().lower()

    def _should_use_expensive_senko_postprocessing(
        self,
        audio_duration_sec: float,
    ) -> bool:
        profile = self._get_diarization_profile()
        if profile == "fast_cpu":
            return False
        if profile == "balanced_cpu" and audio_duration_sec >= 180.0:
            return False
        return True

    @staticmethod
    def _parse_backend_order(value: str) -> List[str]:
        parsed: List[str] = []
        for raw in value.split(","):
            candidate = SpeakerDiarizationService._BACKEND_ALIASES.get(
                raw.strip().lower(), ""
            )
            if candidate and candidate != "auto" and candidate not in parsed:
                parsed.append(candidate)
        return parsed

    def _build_audio_profile(self, audio_path: str) -> Dict[str, Any]:
        profile: Dict[str, Any] = {
            "duration_sec": 0.0,
            "channels": 1,
            "sample_rate": 16000,
            "sample_width": 2,
            "telephony_like": False,
            "speech_ratio": None,
            "short_speech_ratio": None,
            "speech_fragments_per_min": None,
            "rms": None,
            "peak": None,
            "crest_factor": None,
            "near_silence_ratio": None,
            "channel_correlation": None,
            "channel_energy_ratio": None,
        }
        try:
            audio = _load_audio_pydub(audio_path)
            duration_sec = max(0.001, len(audio) / 1000.0)
            profile["duration_sec"] = round(duration_sec, 3)
            profile["channels"] = int(audio.channels)
            profile["sample_rate"] = int(audio.frame_rate)
            profile["sample_width"] = int(audio.sample_width)

            full_scale = float((1 << (8 * max(audio.sample_width, 1) - 1)) - 1)
            samples = np.array(audio.get_array_of_samples(), dtype=np.float64)
            if audio.channels > 1 and samples.size >= audio.channels:
                samples = samples.reshape((-1, audio.channels)).mean(axis=1)
            if samples.size > 0 and full_scale > 0:
                abs_samples = np.abs(samples)
                rms = float(np.sqrt(np.mean(samples**2)))
                peak = float(np.max(abs_samples))
                profile["rms"] = round(rms / full_scale, 6)
                profile["peak"] = round(peak / full_scale, 6)
                if rms > 1e-9:
                    profile["crest_factor"] = round(peak / rms, 4)
                near_silence_threshold = full_scale * 0.015
                profile["near_silence_ratio"] = round(
                    float(np.mean(abs_samples <= near_silence_threshold)),
                    4,
                )

            if profile["channels"] >= 2:
                stereo = np.array(audio.get_array_of_samples(), dtype=np.float64)
                if stereo.size >= profile["channels"]:
                    stereo = stereo.reshape((-1, profile["channels"]))
                    left = stereo[:, 0]
                    right = stereo[:, 1]
                    left_centered = left - np.mean(left)
                    right_centered = right - np.mean(right)
                    denom = np.sqrt(
                        np.sum(left_centered**2) * np.sum(right_centered**2)
                    )
                    if denom > 1e-9:
                        corr = float(np.sum(left_centered * right_centered) / denom)
                        profile["channel_correlation"] = round(corr, 4)
                    left_energy = float(np.mean(left**2))
                    right_energy = float(np.mean(right**2))
                    ratio = max(left_energy, right_energy) / max(
                        min(left_energy, right_energy),
                        1e-9,
                    )
                    profile["channel_energy_ratio"] = round(ratio, 3)

            telephony_like = bool(audio.frame_rate <= 16000)
            auto_telephony = bool(getattr(self.config, "TELEPHONY_AUTO_DETECT", True))
            if auto_telephony and samples.size > 0 and audio.frame_rate > 0:
                max_analyze = min(samples.size, int(audio.frame_rate * 30))
                if max_analyze > 2048:
                    mono = samples[:max_analyze] / max(full_scale, 1.0)
                    spectrum = np.abs(np.fft.rfft(mono))
                    freqs = np.fft.rfftfreq(mono.size, d=1.0 / float(audio.frame_rate))
                    total_energy = float(np.sum(spectrum))
                    if total_energy > 1e-9:
                        low_band = float(np.sum(spectrum[(freqs >= 200.0) & (freqs <= 3400.0)]))
                        high_band = float(np.sum(spectrum[freqs > 3800.0]))
                        if low_band > 0.0 and (high_band / low_band) < 0.18:
                            telephony_like = True
            profile["telephony_like"] = telephony_like
        except Exception as exc:
            self.logger.warn("Audio profile: не удалось прочитать файл: %s", exc)
            return profile

        wav_path = audio_path
        tmp_path: Optional[str] = None
        try:
            if not _is_already_16k_mono_wav_fast(audio_path):
                tmp_path = tempfile.mktemp(suffix=".wav")
                _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak=False)
                wav_path = tmp_path

            vad_result = self.vad_service.detect_speech(
                wav_path,
                profile='auto',
                purpose='profile',
                hints={
                    'preprocessing_profile': (
                        'telephony' if profile.get('telephony_like') else 'minimal'
                    )
                },
            )
            speech_timestamps = [
                {'start': start, 'end': end}
                for start, end in vad_result.segments_sec
            ]
            if speech_timestamps:
                total_speech = sum(
                    max(0.0, float(seg["end"]) - float(seg["start"]))
                    for seg in speech_timestamps
                )
                short_count = sum(
                    1
                    for seg in speech_timestamps
                    if (float(seg["end"]) - float(seg["start"])) < 1.2
                )
                duration_sec = float(profile["duration_sec"])
                profile["speech_ratio"] = round(
                    min(1.0, total_speech / max(duration_sec, 1e-6)),
                    4,
                )
                profile["short_speech_ratio"] = round(
                    short_count / max(len(speech_timestamps), 1),
                    4,
                )
                profile["speech_fragments_per_min"] = round(
                    len(speech_timestamps) / max(duration_sec / 60.0, 1e-6),
                    3,
                )
            profile['vad'] = {
                'speech_ratio': vad_result.speech_ratio,
                'threshold_used': vad_result.threshold_used,
                'fallbacks': vad_result.fallbacks,
                'quality_flags': vad_result.quality_flags,
            }
        except Exception as exc:
            self.logger.info("Audio profile: VAD-метрики недоступны: %s", exc)
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass

        return profile

    def _build_runtime_profile(self) -> Dict[str, Any]:
        arch_raw = platform.machine().lower()
        if "aarch64" in arch_raw or "arm64" in arch_raw:
            arch = "arm64"
        elif "x86_64" in arch_raw or "amd64" in arch_raw:
            arch = "x86_64"
        else:
            arch = arch_raw

        has_cuda = bool(torch.cuda.is_available())
        pyannote_rs_binary = str(
            getattr(self.config, "PYANNOTE_RS_BINARY", "pyannote-rs")
        )
        pyannote_rs_resolved = (
            pyannote_rs_binary
            if os.path.isabs(pyannote_rs_binary)
            else shutil.which(pyannote_rs_binary)
        )
        pyannote_rs_ok = bool(
            pyannote_rs_resolved
            and os.path.exists(pyannote_rs_resolved)
            and os.access(pyannote_rs_resolved, os.X_OK)
        )

        pyannote_audio_installed = _module_is_available("pyannote.audio")
        wespeaker_available = _module_is_available("wespeaker")
        pyannote_audio_device = (
            str(getattr(self.config, "PYANNOTE_AUDIO_DEVICE", "auto")).strip().lower()
        )
        if pyannote_audio_device == "auto":
            pyannote_audio_device = "cuda" if has_cuda else "cpu"

        pyannote_audio_allow_cpu = bool(
            getattr(self.config, "PYANNOTE_AUDIO_ALLOW_CPU", False)
        )
        pyannote_audio_model_id = str(
            getattr(
                self.config,
                "PYANNOTE_AUDIO_MODEL_ID",
                "pyannote/speaker-diarization-community-1",
            )
        )
        hf_token = (
            str(getattr(self.config, "PYANNOTE_HF_TOKEN", "")).strip()
            or os.getenv("HF_TOKEN", "").strip()
            or os.getenv("HUGGINGFACE_HUB_TOKEN", "").strip()
        )
        pyannote_audio_token_required = pyannote_audio_model_id.startswith("pyannote/")

        availability = {
            "senko": {"available": True, "reason": ""},
            "wespeaker": {
                "available": wespeaker_available,
                "reason": ""
                if wespeaker_available
                else "пакет wespeaker не установлен",
            },
            "pyannote_rs": {
                "available": pyannote_rs_ok,
                "reason": "" if pyannote_rs_ok else "не найден бинарь pyannote-rs",
                "binary": pyannote_rs_resolved or pyannote_rs_binary,
                "description": "ONNX: segmentation-3.0 + wespeaker CAM++ (fast fallback)",
            },
            "pyannote_audio": {
                "available": pyannote_audio_installed,
                "reason": ""
                if pyannote_audio_installed
                else "пакет pyannote.audio не установлен",
                "device": pyannote_audio_device,
            },
        }

        if availability["pyannote_audio"]["available"] and (
            pyannote_audio_device == "cpu" and not pyannote_audio_allow_cpu
        ):
            availability["pyannote_audio"]["available"] = False
            availability["pyannote_audio"]["reason"] = (
                "использование pyannote.audio на CPU запрещено в конфиге"
            )

        if availability["pyannote_audio"]["available"] and (
            pyannote_audio_token_required and not hf_token
        ):
            availability["pyannote_audio"]["available"] = False
            availability["pyannote_audio"]["reason"] = "требуется HuggingFace токен"

        return {
            "arch": arch,
            "has_cuda": has_cuda,
            "pyannote_audio_device": pyannote_audio_device,
            "pyannote_audio_allow_cpu": pyannote_audio_allow_cpu,
            "pyannote_rs_binary": pyannote_rs_resolved or pyannote_rs_binary,
            "availability": availability,
        }

    def _rank_auto_candidates(
        self,
        audio_profile: Dict[str, Any],
        runtime_profile: Dict[str, Any],
    ) -> List[str]:
        profile_name = (
            str(getattr(self.config, "DIARIZATION_PROFILE", "auto")).strip().lower()
        )

        canary_pct = int(getattr(self.config, "DIARIZATION_CANARY_PCT", 0))
        canary_profile = (
            str(getattr(self.config, "DIARIZATION_CANARY_PROFILE", "")).strip().lower()
        )
        if canary_pct > 0 and canary_profile and canary_profile in self.PROFILES:
            if random.randint(1, 100) <= canary_pct:
                self.logger.info(
                    "Canary rollout: задача направлена на профиль=%s (%d%% chance)",
                    canary_profile,
                    canary_pct,
                )
                profile_name = canary_profile

        if profile_name in self.PROFILES:
            arch = runtime_profile.get("arch", "x86_64")
            has_cuda = runtime_profile.get("has_cuda", False)
            profile_arch = "gpu" if has_cuda else arch
            profile_order = self.PROFILES[profile_name].get(
                profile_arch, self.PROFILES[profile_name].get("x86_64", [])
            )
            if profile_order:
                return list(profile_order)

        default_cpu = "senko,pyannote_rs,wespeaker"
        default_gpu = "senko,pyannote_audio,pyannote_rs,wespeaker"
        default_arm = "senko,wespeaker,pyannote_rs"

        arch = runtime_profile.get("arch", "x86_64")
        if runtime_profile.get("has_cuda"):
            env_order = str(
                getattr(self.config, "DIARIZATION_AUTO_ORDER_GPU", default_gpu)
            )
        elif arch == "arm64":
            env_order = str(
                getattr(self.config, "DIARIZATION_AUTO_ORDER_ARM64", default_arm)
            )
        else:
            env_order = str(
                getattr(self.config, "DIARIZATION_AUTO_ORDER_CPU", default_cpu)
            )

        order = self._parse_backend_order(env_order)
        if not order:
            order = self._parse_backend_order(
                default_gpu if runtime_profile.get("has_cuda") else default_cpu
            )

        short_ratio = audio_profile.get("short_speech_ratio")
        speech_density = audio_profile.get("speech_fragments_per_min")
        if (
            runtime_profile.get("has_cuda")
            and "pyannote_audio" in order
            and isinstance(short_ratio, (int, float))
            and isinstance(speech_density, (int, float))
            and (short_ratio >= 0.45 or speech_density >= 18.0)
        ):
            order = [b for b in order if b != "pyannote_audio"]
            order.insert(1 if order and order[0] == "senko" else 0, "pyannote_audio")

        return order

    def _select_probe_windows(self, duration_sec: float) -> List[Tuple[float, float]]:
        window_sec = max(
            8.0,
            float(getattr(self.config, "DIARIZATION_PROBE_WINDOW_SEC", 20.0)),
        )
        max_windows = max(
            1,
            int(getattr(self.config, "DIARIZATION_PROBE_MAX_WINDOWS", 2)),
        )
        duration_sec = max(0.0, float(duration_sec))
        if duration_sec <= 0.0:
            return []
        if duration_sec <= window_sec * 1.2:
            return [(0.0, duration_sec)]

        fractions = [0.18, 0.55, 0.82]
        windows: List[Tuple[float, float]] = []
        for frac in fractions:
            if len(windows) >= max_windows:
                break
            start = max(
                0.0,
                min(
                    duration_sec - window_sec,
                    (duration_sec * frac) - (window_sec / 2.0),
                ),
            )
            end = min(duration_sec, start + window_sec)
            if end - start < 5.0:
                continue
            if windows and abs(start - windows[-1][0]) < (window_sec * 0.5):
                continue
            windows.append((round(start, 3), round(end, 3)))

        if not windows:
            start = max(0.0, (duration_sec - window_sec) / 2.0)
            windows.append(
                (round(start, 3), round(min(duration_sec, start + window_sec), 3))
            )
        return windows

    def _build_probe_clips(
        self,
        audio_path: str,
        windows: List[Tuple[float, float]],
    ) -> List[Tuple[str, float, Tuple[float, float]]]:
        if not windows:
            return []

        audio = _load_audio_pydub(audio_path)
        clips: List[Tuple[str, float, Tuple[float, float]]] = []
        for start_sec, end_sec in windows:
            clip = audio[int(start_sec * 1000) : int(end_sec * 1000)]
            clip_duration = len(clip) / 1000.0
            if clip_duration < 5.0:
                continue
            clip_path = tempfile.mktemp(suffix=".wav")
            clip.export(clip_path, format="wav")
            clips.append((clip_path, clip_duration, (start_sec, end_sec)))
        return clips

    @staticmethod
    def _effective_probe_score(
        metrics: Dict[str, Any],
        speaker_mode: str,
        duration_sec: float,
    ) -> float:
        score = float(metrics.get("score", 0.0))
        if speaker_mode != "fixed_2":
            return score

        switches_per_min = float(metrics.get("switches_per_min", 0.0))
        penalty = 0.0
        if duration_sec >= 12.0 and switches_per_min < 6.0:
            penalty += min(0.25, ((6.0 - switches_per_min) / 6.0) * 0.25)
        if duration_sec >= 12.0 and switches_per_min < 4.0:
            penalty += 0.08
        return max(0.0, score - penalty)

    def _select_backend_by_probes(
        self,
        audio_path: str,
        candidates: List[str],
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
        audio_profile: Dict[str, Any],
        runtime_profile: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        if not bool(getattr(self.config, "DIARIZATION_PROBE_ENABLED", True)):
            return None

        duration_sec = float((audio_profile or {}).get("duration_sec") or 0.0)
        probe_min_duration = float(
            getattr(self.config, "DIARIZATION_PROBE_MIN_DURATION_SEC", 180.0)
        )
        if duration_sec < probe_min_duration:
            return None
        windows = self._select_probe_windows(duration_sec)
        if not windows:
            return None

        probe_clips = self._build_probe_clips(audio_path, windows)
        if not probe_clips:
            return None

        availability = (runtime_profile or {}).get("availability", {})
        margin = max(
            0.0,
            float(getattr(self.config, "DIARIZATION_PROBE_FAST_MARGIN", 0.03)),
        )
        if duration_sec >= 300.0:
            margin = max(margin, 0.08)
        probe_results: List[Dict[str, Any]] = []

        try:
            for backend in candidates:
                availability_info = availability.get(
                    backend, {"available": True, "reason": ""}
                )
                if not availability_info.get("available", True):
                    probe_results.append(
                        {
                            "backend": backend,
                            "score": 0.0,
                            "time_sec": 0.0,
                            "rtf": 0.0,
                            "segments": 0,
                            "probe_windows": 0,
                            "skipped": True,
                            "reason": availability_info.get("reason", "недоступен"),
                        }
                    )
                    continue

                scores: List[float] = []
                elapsed_values: List[float] = []
                rtf_values: List[float] = []
                segments_total = 0
                last_error = ""

                for clip_path, clip_duration, _window in probe_clips:
                    started_at = time.perf_counter()
                    try:
                        segments = self._diarize_via_backend(
                            backend=backend,
                            audio_path=clip_path,
                            speaker_mode=speaker_mode,
                            num_speakers=num_speakers,
                            max_speakers=max_speakers,
                            skip_refinement=backend == "senko",
                        )
                    except Exception as exc:
                        last_error = str(exc)
                        continue

                    elapsed = time.perf_counter() - started_at
                    metrics = self._collect_diarization_metrics(
                        segments=segments,
                        speaker_mode=speaker_mode,
                        num_speakers=num_speakers,
                        max_speakers=max_speakers,
                        audio_profile={"duration_sec": clip_duration},
                    )
                    scores.append(
                        self._effective_probe_score(
                            metrics,
                            speaker_mode=speaker_mode,
                            duration_sec=clip_duration,
                        )
                    )
                    elapsed_values.append(elapsed)
                    rtf_values.append(elapsed / max(clip_duration, 1e-6))
                    segments_total += len(segments)

                if scores:
                    probe_results.append(
                        {
                            "backend": backend,
                            "score": round(float(statistics.median(scores)), 4),
                            "time_sec": round(
                                float(statistics.median(elapsed_values)), 3
                            ),
                            "rtf": round(float(statistics.median(rtf_values)), 4),
                            "segments": segments_total,
                            "probe_windows": len(scores),
                        }
                    )
                else:
                    probe_results.append(
                        {
                            "backend": backend,
                            "score": 0.0,
                            "time_sec": 0.0,
                            "rtf": 0.0,
                            "segments": 0,
                            "probe_windows": 0,
                            "error": last_error or "probe failed",
                        }
                    )

            viable = [
                item for item in probe_results if item.get("probe_windows", 0) > 0
            ]
            if not viable:
                return None

            best_quality = max(float(item.get("score", 0.0)) for item in viable)
            near_best = [
                item
                for item in viable
                if float(item.get("score", 0.0)) >= best_quality - margin
            ]
            candidate_index = {backend: idx for idx, backend in enumerate(candidates)}
            selected = min(
                near_best,
                key=lambda item: (
                    float(item.get("time_sec", 0.0)),
                    candidate_index.get(str(item.get("backend")), 999),
                ),
            )
            best_backend = max(
                viable,
                key=lambda item: float(item.get("score", 0.0)),
            )
            decision = (
                "fast_within_margin"
                if str(selected.get("backend")) != str(best_backend.get("backend"))
                else "best_quality"
            )
            return {
                "selected_backend": str(selected.get("backend")),
                "candidate_scores": probe_results,
                "probe_selection": {
                    "windows": windows,
                    "decision": decision,
                    "best_quality_backend": str(best_backend.get("backend")),
                    "fast_margin": margin,
                },
            }
        finally:
            for clip_path, _clip_duration, _window in probe_clips:
                if os.path.exists(clip_path):
                    try:
                        os.remove(clip_path)
                    except Exception:
                        pass

    @staticmethod
    def _calc_covered_duration(segments: List[Dict[str, Any]]) -> float:
        if not segments:
            return 0.0
        spans = sorted(
            [
                (float(s.get("start", 0.0)), float(s.get("end", 0.0)))
                for s in segments
                if float(s.get("end", 0.0)) > float(s.get("start", 0.0))
            ],
            key=lambda x: x[0],
        )
        if not spans:
            return 0.0
        covered = 0.0
        cur_start, cur_end = spans[0]
        for start, end in spans[1:]:
            if start <= cur_end:
                cur_end = max(cur_end, end)
                continue
            covered += cur_end - cur_start
            cur_start, cur_end = start, end
        covered += cur_end - cur_start
        return max(0.0, covered)

    @staticmethod
    def _calc_ping_pong_penalty(segments: List[Dict[str, Any]]) -> float:
        if len(segments) < 4:
            return 0.0
        sorted_segments = sorted(segments, key=lambda x: float(x.get("start", 0.0)))
        events = 0
        for i in range(3, len(sorted_segments)):
            s0 = sorted_segments[i - 3]
            s1 = sorted_segments[i - 2]
            s2 = sorted_segments[i - 1]
            s3 = sorted_segments[i]
            a = int(s0.get("speaker_id", 1))
            b = int(s1.get("speaker_id", 1))
            c = int(s2.get("speaker_id", 1))
            d = int(s3.get("speaker_id", 1))
            if a != b and a == c and b == d:
                d0 = float(s0.get("end", 0.0)) - float(s0.get("start", 0.0))
                d1 = float(s1.get("end", 0.0)) - float(s1.get("start", 0.0))
                d2 = float(s2.get("end", 0.0)) - float(s2.get("start", 0.0))
                d3 = float(s3.get("end", 0.0)) - float(s3.get("start", 0.0))
                if max(d0, d1, d2, d3) <= 1.5:
                    events += 1
        return min(1.0, events / max(1, len(sorted_segments) - 1))

    @staticmethod
    def _build_turn_profile(segments: List[Dict[str, Any]]) -> Dict[str, float]:
        if not segments:
            return {
                "median_turn_sec": 0.0,
                "p25_turn_sec": 0.0,
                "short_turn_ratio": 0.0,
                "turns_per_min": 0.0,
                "avg_turn_sec": 0.0,
            }

        ordered = sorted(segments, key=lambda x: float(x.get("start", 0.0)))
        durations = [
            max(0.0, float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)))
            for seg in ordered
        ]
        durations = [duration for duration in durations if duration > 0.0]
        if not durations:
            return {
                "median_turn_sec": 0.0,
                "p25_turn_sec": 0.0,
                "short_turn_ratio": 0.0,
                "turns_per_min": 0.0,
                "avg_turn_sec": 0.0,
            }

        total_span = max(
            0.001,
            float(ordered[-1].get("end", 0.0)) - float(ordered[0].get("start", 0.0)),
        )
        p25_idx = max(0, int(round((len(durations) - 1) * 0.25)))
        sorted_durations = sorted(durations)
        p25 = sorted_durations[p25_idx]
        short_turn_ratio = sum(1 for duration in durations if duration < 2.0) / max(
            len(durations),
            1,
        )
        turns_per_min = len(durations) / max(total_span / 60.0, 1e-6)

        return {
            "median_turn_sec": float(statistics.median(durations)),
            "p25_turn_sec": float(p25),
            "short_turn_ratio": float(short_turn_ratio),
            "turns_per_min": float(turns_per_min),
            "avg_turn_sec": float(sum(durations) / len(durations)),
        }

    def _collect_diarization_metrics(
        self,
        segments: List[Dict[str, Any]],
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
        audio_profile: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        if not segments:
            return {
                "score": 0.0,
                "n_segments": 0,
                "n_speakers": 0,
                "speech_coverage": 0.0,
                "short_turn_ratio": 1.0,
                "switches_per_min": 0.0,
                "ping_pong_penalty": 1.0,
                "speaker_match_score": 0.0,
                "balance_score": 0.0,
            }

        ordered = sorted(segments, key=lambda x: float(x.get("start", 0.0)))
        durations = [
            max(0.0, float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)))
            for seg in ordered
        ]
        total_turn = sum(durations)
        if total_turn <= 0.0:
            return {
                "score": 0.0,
                "n_segments": len(ordered),
                "n_speakers": 0,
                "speech_coverage": 0.0,
                "short_turn_ratio": 1.0,
                "switches_per_min": 0.0,
                "ping_pong_penalty": 1.0,
                "speaker_match_score": 0.0,
                "balance_score": 0.0,
            }

        speaker_durations: Dict[int, float] = {}
        switches = 0
        prev_sid: Optional[int] = None
        for seg in ordered:
            sid = int(seg.get("speaker_id", 1))
            dur = max(0.0, float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)))
            speaker_durations[sid] = speaker_durations.get(sid, 0.0) + dur
            if prev_sid is not None and sid != prev_sid:
                switches += 1
            prev_sid = sid

        n_speakers = len(speaker_durations)
        covered_duration = self._calc_covered_duration(ordered)
        audio_duration = float((audio_profile or {}).get("duration_sec") or 0.0)
        if audio_duration <= 0.0:
            audio_duration = covered_duration
        speech_coverage = min(1.0, covered_duration / max(audio_duration, 1e-6))

        expected = int(num_speakers or 2) if speaker_mode == "fixed_2" else None
        if expected:
            speaker_match_score = max(0.0, 1.0 - (abs(n_speakers - expected) * 0.5))
        elif max_speakers and n_speakers > int(max_speakers):
            speaker_match_score = max(
                0.0,
                1.0 - ((n_speakers - int(max_speakers)) / max(1, int(max_speakers))),
            )
        else:
            speaker_match_score = 1.0

        shares = [d / total_turn for d in speaker_durations.values() if d > 1e-6]
        if len(shares) <= 1:
            balance_score = 0.0
        else:
            entropy = -sum(p * math.log(p + 1e-12) for p in shares)
            max_entropy = math.log(len(shares))
            balance_score = max(0.0, min(1.0, entropy / max(max_entropy, 1e-6)))

        short_turn_ratio = sum(1 for d in durations if d < 1.0) / max(len(durations), 1)
        short_turn_score = max(0.0, 1.0 - (short_turn_ratio / 0.7))

        switches_per_min = switches / max(covered_duration / 60.0, 1e-6)
        switch_score = 1.0
        if switches_per_min > 14.0:
            switch_score = max(0.0, 1.0 - ((switches_per_min - 14.0) / 26.0))
        if expected and covered_duration >= 60.0 and switches_per_min < 6.0:
            switch_score = min(
                switch_score,
                max(0.0, switches_per_min / 6.0),
            )

        ping_pong_penalty = self._calc_ping_pong_penalty(ordered)
        ping_pong_score = 1.0 - ping_pong_penalty

        coverage_score = max(0.0, min(1.0, speech_coverage / 0.85))

        score = (
            0.30 * speaker_match_score
            + 0.15 * balance_score
            + 0.15 * short_turn_score
            + 0.15 * switch_score
            + 0.15 * ping_pong_score
            + 0.10 * coverage_score
        )
        if expected and covered_duration >= 60.0 and balance_score < 0.75:
            if switches_per_min < 4.0:
                score = min(score, 0.74)
            elif switches_per_min < 6.0:
                score = min(score, 0.84)

        median_turn = statistics.median(durations) if durations else 0.0
        return {
            "score": round(max(0.0, min(1.0, score)), 4),
            "n_segments": len(ordered),
            "n_speakers": n_speakers,
            "speaker_match_score": round(speaker_match_score, 4),
            "balance_score": round(balance_score, 4),
            "short_turn_ratio": round(short_turn_ratio, 4),
            "median_turn_sec": round(float(median_turn), 4),
            "switches_per_min": round(float(switches_per_min), 4),
            "ping_pong_penalty": round(float(ping_pong_penalty), 4),
            "speech_coverage": round(float(speech_coverage), 4),
        }

    def _init_backend_service(self, backend: str) -> None:
        with self._backend_init_lock:
            if backend == "senko" and self.senko_diarizer is None:
                self._init_senko()
            elif backend == "wespeaker" and self.wespeaker_service is None:
                self._init_wespeaker()
            elif backend == "pyannote_rs" and self.pyannote_rs_service is None:
                self._init_pyannote_rs()
            elif backend == "pyannote_audio" and self.pyannote_audio_service is None:
                self._init_pyannote_audio()

    def _diarize_via_backend(
        self,
        backend: str,
        audio_path: str,
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
        skip_refinement: bool = False,
    ) -> List[Dict[str, Any]]:
        self._set_backend_hints()
        if backend == "senko":
            return self._diarize_senko(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
                skip_refinement=skip_refinement,
            )
        if backend == "wespeaker":
            return self._diarize_wespeaker(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
            )
        if backend == "pyannote_rs":
            self._init_backend_service("pyannote_rs")
            if self.pyannote_rs_service is None:
                raise RuntimeError("backend pyannote-rs не инициализирован")
            segments = self.pyannote_rs_service.diarize(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
            )
            if speaker_mode == "fixed_2":
                segments = self._collapse_to_n_speakers(
                    segments, int(num_speakers or 2)
                )
            elif max_speakers:
                segments = self._collapse_to_n_speakers(segments, int(max_speakers))
            return segments
        if backend == "pyannote_audio":
            self._init_backend_service("pyannote_audio")
            if self.pyannote_audio_service is None:
                raise RuntimeError("backend pyannote.audio не инициализирован")
            segments = self.pyannote_audio_service.diarize(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
            )
            if speaker_mode == "fixed_2":
                segments = self._collapse_to_n_speakers(
                    segments, int(num_speakers or 2)
                )
            elif max_speakers:
                segments = self._collapse_to_n_speakers(segments, int(max_speakers))
            return segments
        raise ValueError(f"Неизвестный backend диаризации: {backend}")

    def _diarize_wespeaker(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        self._init_backend_service("wespeaker")
        if self.wespeaker_service is None:
            raise RuntimeError("backend WeSpeaker не инициализирован")

        raw_segments = self.wespeaker_service.diarize(
            audio_path=audio_path,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
        )
        if not raw_segments:
            return []

        label_map: Dict[str, int] = {}
        next_id = 1
        segments: List[Dict[str, Any]] = []
        for seg in raw_segments:
            raw_label = str(seg.get("speaker", "SPEAKER_01"))
            if raw_label not in label_map:
                label_map[raw_label] = next_id
                next_id += 1
            speaker_id = label_map[raw_label]
            segments.append(
                {
                    "start": round(float(seg.get("start", 0.0)), 3),
                    "end": round(float(seg.get("end", 0.0)), 3),
                    "speaker_id": speaker_id,
                    "speaker": f"SPEAKER {speaker_id}",
                }
            )

        if speaker_mode == "fixed_2":
            target = int(num_speakers or 2)
            segments = self._collapse_to_n_speakers(segments, target)
        elif max_speakers:
            segments = self._collapse_to_n_speakers(segments, int(max_speakers))

        return sorted(segments, key=lambda x: x["start"])

    def _init_backend(self) -> None:
        if self.backend == "auto":
            profile = self._get_diarization_profile()
            if profile in ("accuracy_cpu", "balanced_cpu"):
                self.logger.info(
                    "Auto-режим: предзагрузка primary backend=senko для profile=%s",
                    profile,
                )
                self._init_backend_service("senko")
            else:
                self.logger.info(
                    "Auto-режим: включена ленивая инициализация backend-ов"
                )
            return
        self._init_backend_service(self.backend)

    def _diarize_senko(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
        skip_refinement: bool = False,
    ) -> List[Dict[str, Any]]:
        self._init_backend_service("senko")
        if self.senko_diarizer is None:
            raise RuntimeError("backend Senko не инициализирован")

        use_librosa = getattr(self.config, "DIARIZATION_RESAMPLE", False)
        normalize_peak = getattr(self.config, "DIARIZATION_NORMALIZE_PEAK", False)
        stereo_split = getattr(self.config, "DIARIZATION_STEREO_SPLIT", False) and (
            int(num_speakers or 2) == 2
        )

        audio_seg = _load_audio_pydub(audio_path)
        audio_duration_sec = max(0.0, len(audio_seg) / 1000.0)
        is_stereo = audio_seg.channels >= 2
        if stereo_split and is_stereo:
            return self._diarize_stereo_split(audio_path, use_librosa, normalize_peak)

        already_prepared = _is_already_16k_mono_wav_fast(audio_path)

        tmp_path: Optional[str] = None
        try:
            if already_prepared:
                tmp_path = audio_path
                self.logger.info(
                    "Diarization: fast-path — WAV уже 16kHz mono 16-bit, повторная конвертация пропущена"
                )
            else:
                tmp_path = tempfile.mktemp(suffix=".wav")
                preprocessing_profile = str(
                    getattr(self.config, "PREPROCESSING_PROFILE", "minimal")
                )
                if use_librosa:
                    _prepare_wav_mono_librosa(
                        audio_path,
                        tmp_path,
                        normalize_peak,
                        preprocessing_profile=preprocessing_profile,
                    )
                    self.logger.info(
                        "Diarization: WAV подготовлен через librosa (resample soxr_hq)"
                    )
                else:
                    _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)
                if normalize_peak and not use_librosa:
                    self.logger.info(
                        "Diarization: применена пиковая нормализация (pydub)"
                    )

            use_accurate = getattr(self.config, "DIARIZATION_ACCURATE", False)
            if use_accurate:
                self.logger.info(
                    "Diarization: accurate=True (shorter subsegments, better for similar voices)"
                )

            target_speakers = (
                int(num_speakers or 2) if speaker_mode == "fixed_2" else None
            )
            # Принудительно задаем точное количество спикеров для спектральной кластеризации,
            # чтобы алгоритм не делал 1 спикера при плохом (телефонном) качестве звука.
            if target_speakers and hasattr(self.senko_diarizer, "spectral_cluster"):
                try:
                    self.senko_diarizer.spectral_cluster.cluster.k = target_speakers
                    self.logger.info(
                        "Diarization: forced oracle_num=%s for SpectralCluster",
                        target_speakers,
                    )
                except Exception as e:
                    self.logger.warn("Failed to force oracle_num: %s", e)

            diarization_result = None
            try:
                diarization_result = self.senko_diarizer.diarize(
                    tmp_path,
                    accurate=use_accurate,
                    generate_colors=False,
                )
            except Exception as e:
                err_str = str(e)
                if use_librosa and (
                    "get_call_template" in err_str or "function" in err_str
                ):
                    self.logger.warn(
                        "Diarization: senko ошибка при WAV из librosa (%s), повтор через pydub",
                        err_str[:80],
                    )
                    _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)
                    try:
                        diarization_result = self.senko_diarizer.diarize(
                            tmp_path,
                            accurate=use_accurate,
                            generate_colors=False,
                        )
                    except Exception:
                        raise e
                else:
                    raise
            if diarization_result is None:
                diarization_result = {}
            merged_segments = (diarization_result or {}).get("merged_segments") or []
            raw_segments_senko = (diarization_result or {}).get("raw_segments") or []

            raw_speakers = (diarization_result or {}).get("raw_speakers_detected")
            merged_speakers = (diarization_result or {}).get("merged_speakers_detected")
            n_merged = len(merged_segments)
            if n_merged == 0:
                self.logger.warn(
                    "Senko diarize returned empty merged_segments (raw_speakers_detected=%s, merged_speakers_detected=%s)",
                    raw_speakers,
                    merged_speakers,
                )
            else:
                self.logger.info(
                    "Senko diarize: raw_speakers_detected=%s, merged_speakers_detected=%s, len(merged_segments)=%s",
                    raw_speakers,
                    merged_speakers,
                    n_merged,
                )

            centroids = (diarization_result or {}).get("speaker_centroids") or {}
            vad_segments_raw = (diarization_result or {}).get("vad") or []

            target_speakers = (
                int(num_speakers or 2)
                if speaker_mode == "fixed_2"
                else (int(max_speakers or 0) or 999)
            )
            raw_turn_profile = self._build_turn_profile(raw_segments_senko)
            merged_turn_profile = self._build_turn_profile(merged_segments)
            self._set_backend_hints(
                {
                    "pipeline_turn_profile": raw_turn_profile,
                    "raw_turn_profile": raw_turn_profile,
                    "merged_turn_profile": merged_turn_profile,
                    "raw_segments_count": len(raw_segments_senko),
                    "merged_segments_count": len(merged_segments),
                }
            )

            def _speaker_count(segments: List[Dict[str, Any]]) -> int:
                return len({str(seg.get("speaker", "")) for seg in segments})

            merged_count = int(merged_speakers or _speaker_count(merged_segments))
            raw_count = int(raw_speakers or _speaker_count(raw_segments_senko))
            merged_keeps_target = (
                merged_count >= target_speakers and len(merged_segments) > 0
            )
            raw_keeps_target = (
                raw_count >= target_speakers and len(raw_segments_senko) > 0
            )

            if merged_keeps_target:
                segments_source = merged_segments
                self.logger.info(
                    "Using merged_segments for transcript stability (merged_speakers=%s, raw_speakers=%s)",
                    merged_count,
                    raw_count,
                )
            elif raw_keeps_target:
                segments_source = raw_segments_senko
                self.logger.info(
                    "Using raw_segments because merged_segments lost target speakers (merged_speakers=%s, raw_speakers=%s)",
                    merged_count,
                    raw_count,
                )
            else:
                segments_source = merged_segments or raw_segments_senko

            refine_enabled = (
                getattr(self.config, "DIARIZATION_REFINE_ENABLED", False)
                and not skip_refinement
            )
            expensive_postprocessing = self._should_use_expensive_senko_postprocessing(
                audio_duration_sec
            )
            if (
                refine_enabled
                and centroids
                and len(segments_source) > 0
                and tmp_path
                and os.path.exists(tmp_path)
            ):
                if not expensive_postprocessing:
                    self.logger.info(
                        "Skipping expensive senko post-processing for profile=%s duration=%.1fs",
                        self._get_diarization_profile(),
                        audio_duration_sec,
                    )
                elif self._is_unbalanced(segments_source, threshold=2.5):
                    self.logger.info(
                        "Unbalanced speakers detected, trying fine-grained re-clustering..."
                    )
                    try:
                        reclustered = self._full_fine_recluster(
                            tmp_path, vad_segments_raw, target_speakers
                        )
                        if reclustered and self._is_more_balanced(
                            reclustered, segments_source
                        ):
                            self.logger.info(
                                "Re-clustering accepted: %d segments (improved balance)",
                                len(reclustered),
                            )
                            segments_source = reclustered
                            centroids = {}
                        elif reclustered:
                            self.logger.info(
                                "Re-clustering produced %d segments but not better, using refinement",
                                len(reclustered),
                            )
                    except Exception as e:
                        self.logger.warn("Fine-grained re-clustering failed: %s", e)
                    if centroids:
                        self.logger.info(
                            "Re-clustering still unbalanced, falling back to refinement"
                        )

                if expensive_postprocessing and centroids and len(segments_source) > 0:
                    try:
                        segments_source = self._refine_speaker_boundaries(
                            segments_source, centroids, tmp_path, vad_segments_raw
                        )
                    except Exception as e:
                        self.logger.warn(
                            "Refinement failed, using base segments: %s", e
                        )
        finally:
            if tmp_path and not already_prepared and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass

        if not segments_source:
            return []

        label_map: Dict[str, int] = {}
        next_id = 1
        segments: List[Dict[str, Any]] = []
        for seg in segments_source:
            raw_label = str(seg.get("speaker", "SPEAKER_01"))
            if raw_label not in label_map:
                label_map[raw_label] = next_id
                next_id += 1
            speaker_id = label_map[raw_label]
            segments.append(
                {
                    "start": round(float(seg.get("start", 0.0)), 3),
                    "end": round(float(seg.get("end", 0.0)), 3),
                    "speaker_id": speaker_id,
                    "speaker": f"SPEAKER {speaker_id}",
                }
            )

        if speaker_mode == "fixed_2":
            target = int(num_speakers or 2)
            segments = self._collapse_to_n_speakers(segments, target)
        elif max_speakers:
            segments = self._collapse_to_n_speakers(segments, int(max_speakers))

        return sorted(segments, key=lambda x: x["start"])

    def _diarize_stereo_split(
        self, audio_path: str, use_librosa: bool, normalize_peak: bool
    ) -> List[Dict[str, Any]]:
        """Стерео: левый канал = спикер 1, правый = спикер 2. Запускаем senko на каждом канале отдельно и объединяем сегменты."""
        audio = _load_audio_pydub(audio_path)
        if audio.channels < 2:
            return []
        left = audio.split_to_mono()[0]
        right = audio.split_to_mono()[1]
        left_path = tempfile.mktemp(suffix="_L.wav")
        right_path = tempfile.mktemp(suffix="_R.wav")
        try:
            left = left.set_frame_rate(16000).set_sample_width(2)
            right = right.set_frame_rate(16000).set_sample_width(2)
            left.export(left_path, format="wav")
            right.export(right_path, format="wav")

            self.logger.info("Diarization: режим stereo split (L=спикер 1, R=спикер 2)")
            res_l = self.senko_diarizer.diarize(
                left_path, accurate=False, generate_colors=False
            )
            res_r = self.senko_diarizer.diarize(
                right_path, accurate=False, generate_colors=False
            )
            segs_l = (res_l or {}).get("merged_segments") or []
            segs_r = (res_r or {}).get("merged_segments") or []

            segments: List[Dict[str, Any]] = []
            for s in segs_l:
                segments.append(
                    {
                        "start": round(float(s.get("start", 0)), 3),
                        "end": round(float(s.get("end", 0)), 3),
                        "speaker_id": 1,
                        "speaker": "SPEAKER 1",
                    }
                )
            for s in segs_r:
                segments.append(
                    {
                        "start": round(float(s.get("start", 0)), 3),
                        "end": round(float(s.get("end", 0)), 3),
                        "speaker_id": 2,
                        "speaker": "SPEAKER 2",
                    }
                )
            return sorted(segments, key=lambda x: x["start"])
        finally:
            for p in (left_path, right_path):
                if p and os.path.exists(p):
                    try:
                        os.remove(p)
                    except Exception:
                        pass

    def _refine_speaker_boundaries(
        self,
        segments: List[Dict[str, Any]],
        centroids: Dict[str, np.ndarray],
        wav_path: str,
        vad_segments: List[Tuple[float, float]],
    ) -> List[Dict[str, Any]]:
        refine_threshold = float(
            getattr(self.config, "DIARIZATION_REFINE_THRESHOLD_SEC", 2.5)
        )
        window_sec = float(getattr(self.config, "DIARIZATION_REFINE_WINDOW_SEC", 0.75))
        shift_sec = float(getattr(self.config, "DIARIZATION_REFINE_SHIFT_SEC", 0.25))
        min_subseg = float(
            getattr(self.config, "DIARIZATION_REFINE_MIN_SUBSEG_SEC", 0.4)
        )

        long_segments = [
            s for s in segments if (s["end"] - s["start"]) > refine_threshold
        ]
        if not long_segments or len(centroids) < 2:
            return segments

        try:
            import torchaudio
        except ImportError:
            self.logger.warn("Refinement: torchaudio not available, skipping")
            return segments

        centroid_labels = sorted(centroids.keys())
        centroid_matrix = np.stack([centroids[k] for k in centroid_labels])

        device = next(self.senko_diarizer.embeddings_model.parameters()).device
        model = self.senko_diarizer.embeddings_model

        waveform, sr = torchaudio.load(wav_path)
        if sr != 16000:
            waveform = torchaudio.functional.resample(waveform, sr, 16000)
            sr = 16000
        waveform = waveform.squeeze(0)
        if waveform.dtype != torch.float32:
            waveform = waveform.float()

        vad_boundaries: List[float] = []
        for vs, ve in vad_segments:
            if vs > 0.01:
                vad_boundaries.append(vs)
            vad_boundaries.append(ve)
        vad_boundaries.sort()

        window_samples = int(window_sec * sr)
        shift_samples = int(shift_sec * sr)

        all_windows: List[Tuple[int, int, int]] = []
        for seg_idx, seg in enumerate(segments):
            duration = seg["end"] - seg["start"]
            if duration <= refine_threshold:
                continue
            start_sample = int(seg["start"] * sr)
            end_sample = int(seg["end"] * sr)
            pos = start_sample
            while pos + 400 < end_sample:
                win_end = min(pos + window_samples, end_sample)
                all_windows.append((seg_idx, pos, win_end))
                pos += shift_samples

        if not all_windows:
            return segments

        embeddings_map: Dict[int, List[np.ndarray]] = {}
        positions_map: Dict[int, List[Tuple[float, float]]] = {}

        BATCH_SIZE = 64
        for batch_start in range(0, len(all_windows), BATCH_SIZE):
            batch = all_windows[batch_start : batch_start + BATCH_SIZE]
            feature_tensors = []
            batch_info: List[Tuple[int, Tuple[float, float]]] = []

            for seg_idx, pos, win_end in batch:
                audio_chunk = waveform[pos:win_end]
                if audio_chunk.size(0) < 400:
                    continue

                fbank = torchaudio.compliance.kaldi.fbank(
                    audio_chunk.unsqueeze(0),
                    num_mel_bins=80,
                    frame_length=25,
                    frame_shift=10,
                    sample_frequency=sr,
                )
                if fbank.size(0) == 0:
                    continue
                if fbank.size(0) > 1:
                    fbank = fbank - fbank.mean(dim=0, keepdim=True)
                else:
                    continue
                feature_tensors.append(fbank)
                batch_info.append((seg_idx, (pos / sr, win_end / sr)))

            if not feature_tensors:
                continue

            max_len = max(t.size(0) for t in feature_tensors)
            padded = []
            for t in feature_tensors:
                pad_amt = max_len - t.size(0)
                if pad_amt > 0:
                    t = torch.nn.functional.pad(
                        t.unsqueeze(0), (0, 0, 0, pad_amt), "constant", 0.0
                    )
                else:
                    t = t.unsqueeze(0)
                padded.append(t)
            batch_tensor = torch.cat(padded, 0).to(device)

            with torch.no_grad():
                batch_embs = model(batch_tensor).cpu().numpy()

            for i, (seg_idx, position) in enumerate(batch_info):
                embeddings_map.setdefault(seg_idx, []).append(batch_embs[i])
                positions_map.setdefault(seg_idx, []).append(position)

        refined: List[Dict[str, Any]] = []
        refined_count = 0
        new_boundaries_total = 0

        for seg_idx, seg in enumerate(segments):
            duration = seg["end"] - seg["start"]
            if duration <= refine_threshold:
                refined.append(seg)
                continue

            embs = embeddings_map.get(seg_idx)
            positions = positions_map.get(seg_idx)
            if not embs or len(embs) < 3:
                refined.append(seg)
                continue

            emb_matrix = np.stack(embs)
            sims = cosine_similarity(emb_matrix, centroid_matrix)
            labels = np.argmax(sims, axis=1)

            try:
                from scipy.signal import medfilt

                kernel = min(5, len(labels))
                if kernel % 2 == 0:
                    kernel -= 1
                if kernel >= 3 and kernel <= len(labels):
                    labels = medfilt(labels, kernel_size=kernel)
            except ImportError:
                pass

            changes: List[Tuple[float, int]] = []
            for i in range(1, len(labels)):
                if labels[i] != labels[i - 1]:
                    change_t = (positions[i - 1][1] + positions[i][0]) / 2
                    changes.append((change_t, int(labels[i])))

            if not changes:
                refined.append(seg)
                continue

            sub_segs: List[Dict[str, Any]] = []
            prev_time = seg["start"]
            prev_label = int(labels[0])

            for change_t, new_label in changes:
                if change_t - prev_time < min_subseg:
                    continue
                sub_segs.append(
                    {
                        "start": round(prev_time, 3),
                        "end": round(change_t, 3),
                        "speaker": centroid_labels[prev_label],
                    }
                )
                prev_time = change_t
                prev_label = new_label

            if seg["end"] - prev_time >= min_subseg:
                sub_segs.append(
                    {
                        "start": round(prev_time, 3),
                        "end": round(seg["end"], 3),
                        "speaker": centroid_labels[prev_label],
                    }
                )
            else:
                if sub_segs:
                    sub_segs[-1]["end"] = round(seg["end"], 3)

            if len(sub_segs) >= 2:
                merged_sub: List[Dict[str, Any]] = [sub_segs[0]]
                for ss in sub_segs[1:]:
                    if (
                        merged_sub[-1]["speaker"] == ss["speaker"]
                        and ss["start"] - merged_sub[-1]["end"] < 0.05
                    ):
                        merged_sub[-1]["end"] = ss["end"]
                    else:
                        merged_sub.append(ss)
                sub_segs = merged_sub

            if len(sub_segs) < 2:
                refined.append(seg)
                continue

            new_boundaries_total += len(sub_segs) - 1
            refined_count += 1
            refined.extend(sub_segs)

        if refined_count > 0:
            self.logger.info(
                "Refinement: %d long segments split, %d new speaker boundaries detected",
                refined_count,
                new_boundaries_total,
            )
        return sorted(refined, key=lambda x: x["start"])

    def _is_unbalanced(
        self, segments: List[Dict[str, Any]], threshold: float = 3.0
    ) -> bool:
        if not segments:
            return False
        speaker_times: Dict[str, float] = {}
        for s in segments:
            sp = str(s.get("speaker", ""))
            speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
        times = sorted(speaker_times.values(), reverse=True)
        if len(times) < 2 or times[1] < 0.01:
            return True
        return (times[0] / times[1]) > threshold

    def _is_more_balanced(
        self,
        new_segments: List[Dict[str, Any]],
        old_segments: List[Dict[str, Any]],
    ) -> bool:
        if not new_segments or not old_segments:
            return False

        def _ratio(segs: List[Dict[str, Any]]) -> float:
            speaker_times: Dict[str, float] = {}
            for s in segs:
                sp = str(s.get("speaker", ""))
                speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
            times = sorted(speaker_times.values(), reverse=True)
            if len(times) < 2 or times[1] < 0.01:
                return 999.0
            return times[0] / times[1]

        new_ratio = _ratio(new_segments)
        old_ratio = _ratio(old_segments)
        min_segs = min(
            len(set(s.get("speaker", "") for s in new_segments)),
            len(set(s.get("speaker", "") for s in old_segments)),
        )
        return new_ratio < old_ratio * 0.85 and min_segs >= 2

    def _full_fine_recluster(
        self,
        wav_path: str,
        vad_segments: List[Tuple[float, float]],
        num_speakers: int,
    ) -> Optional[List[Dict[str, Any]]]:
        try:
            import torchaudio
            from sklearn.cluster import SpectralClustering
            from sklearn.preprocessing import normalize
            from scipy.signal import medfilt
        except ImportError:
            return None

        waveform, sr = torchaudio.load(wav_path)
        if sr != 16000:
            waveform = torchaudio.functional.resample(waveform, sr, 16000)
            sr = 16000
        waveform = waveform.squeeze(0)
        if waveform.dtype != torch.float32:
            waveform = waveform.float()

        device = next(self.senko_diarizer.embeddings_model.parameters()).device
        model = self.senko_diarizer.embeddings_model

        window_sec = 0.75
        shift_sec = 0.25
        window_samples = int(window_sec * sr)
        shift_samples = int(shift_sec * sr)

        BATCH_SIZE = 64
        all_embeddings: List[np.ndarray] = []
        all_positions: List[Tuple[float, float, int]] = []
        batch_fbank: List[torch.Tensor] = []
        batch_info: List[Tuple[float, float, int]] = []

        for vad_idx, (vad_start, vad_end) in enumerate(vad_segments):
            start_sample = int(vad_start * sr)
            end_sample = int(vad_end * sr)
            pos = start_sample
            while pos + 400 < end_sample:
                win_end = min(pos + window_samples, end_sample)
                audio_chunk = waveform[pos:win_end]
                if audio_chunk.size(0) < 400:
                    pos += shift_samples
                    continue

                fbank = torchaudio.compliance.kaldi.fbank(
                    audio_chunk.unsqueeze(0),
                    num_mel_bins=80,
                    frame_length=25,
                    frame_shift=10,
                    sample_frequency=sr,
                )
                if fbank.size(0) < 2:
                    pos += shift_samples
                    continue
                fbank = fbank - fbank.mean(dim=0, keepdim=True)

                batch_fbank.append(fbank)
                batch_info.append((pos / sr, win_end / sr, vad_idx))

                if len(batch_fbank) >= BATCH_SIZE:
                    self._flush_embedding_batch(
                        batch_fbank,
                        batch_info,
                        model,
                        device,
                        all_embeddings,
                        all_positions,
                    )
                    batch_fbank = []
                    batch_info = []

                pos += shift_samples

        if batch_fbank:
            self._flush_embedding_batch(
                batch_fbank,
                batch_info,
                model,
                device,
                all_embeddings,
                all_positions,
            )

        if len(all_embeddings) < 20:
            return None

        emb_matrix = np.stack(all_embeddings)
        n_speakers = min(num_speakers, len(set(range(num_speakers))))

        clustering = SpectralClustering(
            n_clusters=n_speakers,
            affinity="cosine",
            random_state=42,
            assign_labels="kmeans",
        )
        labels = clustering.fit_predict(emb_matrix)

        kernel = min(7, len(labels))
        if kernel % 2 == 0:
            kernel -= 1
        if kernel >= 3:
            labels = medfilt(labels, kernel_size=kernel)

        segments: List[Dict[str, Any]] = []
        current_label = int(labels[0])
        seg_start = all_positions[0][0]
        seg_end = all_positions[0][1]
        current_vad = all_positions[0][2]

        for i in range(1, len(labels)):
            pos_start, pos_end, vad_idx = all_positions[i]
            label = int(labels[i])

            if vad_idx != current_vad or label != current_label:
                if seg_end - seg_start >= 0.4:
                    segments.append(
                        {
                            "start": round(seg_start, 3),
                            "end": round(seg_end, 3),
                            "speaker": f"SPEAKER_{current_label + 1:02d}",
                        }
                    )
                seg_start = pos_start
                current_label = label
                current_vad = vad_idx

            seg_end = pos_end

        if seg_end - seg_start >= 0.4:
            segments.append(
                {
                    "start": round(seg_start, 3),
                    "end": round(seg_end, 3),
                    "speaker": f"SPEAKER_{current_label + 1:02d}",
                }
            )

        if len(segments) >= 2:
            merged: List[Dict[str, Any]] = [segments[0]]
            for s in segments[1:]:
                if (
                    merged[-1]["speaker"] == s["speaker"]
                    and s["start"] - merged[-1]["end"] < 0.05
                ):
                    merged[-1]["end"] = s["end"]
                else:
                    merged.append(s)
            segments = merged

        speaker_times: Dict[str, float] = {}
        for s in segments:
            sp = s["speaker"]
            speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
        sorted_spks = sorted(speaker_times.items(), key=lambda x: x[1], reverse=True)
        label_map = {
            old: f"SPEAKER_{i + 1:02d}" for i, (old, _) in enumerate(sorted_spks)
        }
        for s in segments:
            s["speaker"] = label_map[s["speaker"]]

        return segments

    @staticmethod
    def _flush_embedding_batch(
        batch_fbank: List[torch.Tensor],
        batch_info: List[Tuple[float, float, int]],
        model: torch.nn.Module,
        device: torch.device,
        out_embeddings: List[np.ndarray],
        out_positions: List[Tuple[float, float, int]],
    ) -> None:
        max_len = max(t.size(0) for t in batch_fbank)
        padded = []
        for t in batch_fbank:
            pad_amt = max_len - t.size(0)
            if pad_amt > 0:
                t = torch.nn.functional.pad(
                    t.unsqueeze(0), (0, 0, 0, pad_amt), "constant", 0.0
                )
            else:
                t = t.unsqueeze(0)
            padded.append(t)
        batch_tensor = torch.cat(padded, 0).to(device)
        with torch.no_grad():
            embs = model(batch_tensor).cpu().numpy()
        for i, info in enumerate(batch_info):
            out_embeddings.append(embs[i])
            out_positions.append(info)

    def assign_speakers_to_asr_segments(
        self,
        asr_segments: List[Dict[str, Any]],
        diarization_segments: List[Dict[str, Any]],
        split_boundaries: bool = True,
    ) -> List[Dict[str, Any]]:
        if not asr_segments:
            return []
        if not diarization_segments:
            result = []
            for s in asr_segments:
                text = (s.get("text") or "").strip()
                if not text:
                    continue
                result.append(
                    {
                        "start": s["start"],
                        "end": s["end"],
                        "text": text,
                        "speaker_id": 1,
                        "speaker": "SPEAKER 1",
                    }
                )
            return result

        mapped: List[Dict[str, Any]] = []
        for asr_seg in asr_segments:
            text = (asr_seg.get("text") or "").strip()
            if not text:
                continue
            start = float(asr_seg["start"])
            end = float(asr_seg["end"])
            if not split_boundaries:
                speaker = self._speaker_by_overlap(start, end, diarization_segments)
                mapped.append(
                    {
                        "start": round(start, 3),
                        "end": round(end, 3),
                        "text": text,
                        "speaker_id": speaker,
                        "speaker": f"SPEAKER {speaker}",
                    }
                )
            else:
                pieces = self._split_asr_segment_by_diarization(
                    start, end, text, diarization_segments
                )
                for piece in pieces:
                    mapped.append(
                        {
                            "start": round(piece["start"], 3),
                            "end": round(piece["end"], 3),
                            "text": piece["text"],
                            "speaker_id": piece["speaker_id"],
                            "speaker": f"SPEAKER {piece['speaker_id']}",
                        }
                    )
        return mapped

    def _split_asr_segment_by_diarization(
        self,
        start: float,
        end: float,
        text: str,
        diarization_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """Boundary-aware assignment: split ASR segment at diarization turn boundaries."""
        turn_boundaries = self._find_turn_boundaries(start, end, diarization_segments)
        if len(turn_boundaries) <= 1:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        aligned_pieces: List[Dict[str, Any]] = []
        for t_start, t_end, speaker_id in turn_boundaries:
            if t_start >= end or t_end <= start:
                continue
            p_start = max(t_start, start)
            p_end = min(t_end, end)
            if p_end <= p_start:
                continue
            aligned_pieces.append(
                {"start": p_start, "end": p_end, "speaker_id": speaker_id}
            )

        if not aligned_pieces:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        assign_min_turn_sec = float(
            getattr(self.config, "DIARIZATION_ASSIGN_MIN_TURN_SEC", 0.45)
        )
        # Apply telephony-loose thresholds whenever EITHER the config says so OR
        # the audio was auto-detected as narrowband telephony in diarize(). Without
        # the auto-detect fallback, any 8 kHz call run under the default
        # PREPROCESSING_PROFILE=minimal silently keeps conservative thresholds
        # and merges short client replies into operator turns.
        is_telephony = (
            str(getattr(self.config, "PREPROCESSING_PROFILE", "minimal")) == "telephony"
            or bool(getattr(self, "_effective_telephony", False))
        )
        if is_telephony:
            telephony_min = float(
                getattr(self.config, "DIARIZATION_TELEPHONY_MIN_TURN_SEC", 0.20)
            )
            assign_min_turn_sec = min(assign_min_turn_sec, telephony_min, 0.20)
        aligned_pieces = self._collapse_micro_turns_for_split(
            aligned_pieces,
            min_turn_sec=assign_min_turn_sec,
        )

        if not self._should_attempt_multi_speaker_split(text, aligned_pieces):
            speaker = self._dominant_speaker_from_pieces(aligned_pieces)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        sentence_pieces = self._assign_sentences_by_diarization(
            start,
            end,
            text,
            aligned_pieces,
        )
        if sentence_pieces and (
            self._is_reasonable_split(sentence_pieces, end - start)
            or self._is_reasonable_backchannel_split(sentence_pieces, end - start)
        ):
            return sentence_pieces

        if not self._should_attempt_word_split(text, aligned_pieces):
            speaker = self._dominant_speaker_from_pieces(aligned_pieces)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        words = text.split()
        if not words:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        total_duration = sum(p["end"] - p["start"] for p in aligned_pieces)
        if total_duration <= 0:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        total_words = len(words)
        words_left = total_words
        duration_left = total_duration
        cursor = 0
        pieces: List[Dict[str, Any]] = []

        for idx, piece in enumerate(aligned_pieces):
            part_duration = piece["end"] - piece["start"]
            parts_left = len(aligned_pieces) - idx

            if idx == len(aligned_pieces) - 1:
                take_words = words_left
            else:
                proportion = part_duration / max(duration_left, 1e-6)
                proposed = int(math.floor(proportion * words_left))
                min_words = 1 if words_left >= parts_left else 0
                max_words = max(0, words_left - (parts_left - 1))
                take_words = min(max_words, max(min_words, proposed))

            if take_words <= 0:
                duration_left -= part_duration
                continue

            piece_words = words[cursor : cursor + take_words]
            cursor += take_words
            words_left -= take_words
            duration_left -= part_duration

            piece_text = " ".join(piece_words).strip()
            if not piece_text:
                continue

            pieces.append(
                {
                    "start": piece["start"],
                    "end": piece["end"],
                    "text": piece_text,
                    "speaker_id": piece["speaker_id"],
                }
            )

        if not pieces:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        if cursor < total_words:
            tail = " ".join(words[cursor:]).strip()
            if tail:
                pieces[-1]["text"] = (pieces[-1]["text"] + " " + tail).strip()

        # Гарантия сохранности текста: при несоответствии возвращаем unsplit сегмент.
        source_tokens = self._normalize_text_for_preservation(text)
        split_tokens = self._normalize_text_for_preservation(
            " ".join((piece.get("text") or "").strip() for piece in pieces)
        )
        if source_tokens != split_tokens:
            speaker = self._dominant_speaker_from_pieces(aligned_pieces)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]
        return pieces

    @staticmethod
    def _normalize_text_for_preservation(text: str) -> List[str]:
        normalized = (text or "").strip().lower().replace("ё", "е")
        normalized = re.sub(r"\s+", " ", normalized).strip()
        return normalized.split() if normalized else []

    @staticmethod
    def _dominant_speaker_from_pieces(pieces: List[Dict[str, Any]]) -> int:
        durations: Dict[int, float] = {}
        for piece in pieces:
            speaker_id = int(piece.get("speaker_id", 1))
            durations[speaker_id] = durations.get(speaker_id, 0.0) + max(
                0.0,
                float(piece.get("end", 0.0)) - float(piece.get("start", 0.0)),
            )
        if not durations:
            return 1
        return max(durations.items(), key=lambda item: item[1])[0]

    def _should_attempt_multi_speaker_split(
        self,
        text: str,
        pieces: List[Dict[str, Any]],
    ) -> bool:
        if len(pieces) < 2:
            return False

        total_duration = sum(
            max(0.0, float(piece["end"]) - float(piece["start"])) for piece in pieces
        )
        if total_duration <= 0.0:
            return False

        speaker_durations: Dict[int, float] = {}
        for piece in pieces:
            speaker_id = int(piece.get("speaker_id", 1))
            duration = max(0.0, float(piece["end"]) - float(piece["start"]))
            speaker_durations[speaker_id] = (
                speaker_durations.get(speaker_id, 0.0) + duration
            )

        if len(speaker_durations) < 2:
            return False

        secondary_duration = total_duration - max(speaker_durations.values())
        secondary_ratio = secondary_duration / max(total_duration, 1e-6)
        low_secondary_min_sec = float(
            getattr(self.config, "DIARIZATION_LOW_SECONDARY_MIN_SEC", 0.18)
        )
        has_backchannel_candidate = self._has_backchannel_split_candidate(text, pieces)
        has_short_reply_candidate = self._has_short_reply_split_candidate(text, pieces)

        # Mirror the auto-detect fallback used in _split_asr_segment_by_diarization
        # so secondary-ratio thresholds also self-adapt to detected narrowband audio.
        is_telephony = (
            str(getattr(self.config, "PREPROCESSING_PROFILE", "minimal")) == "telephony"
            or bool(getattr(self, "_effective_telephony", False))
        )
        if is_telephony:
            min_secondary_ratio = float(
                getattr(self.config, "DIARIZATION_TELEPHONY_SECONDARY_RATIO", 0.10)
            )
            min_secondary_sec = float(
                getattr(self.config, "DIARIZATION_TELEPHONY_SECONDARY_MIN_SEC", 0.35)
            )
            min_secondary_sec = min(min_secondary_sec, 0.35)
        else:
            min_secondary_ratio = 0.15
            min_secondary_sec = 1.2

        if (
            secondary_ratio < min_secondary_ratio
            and secondary_duration < min_secondary_sec
        ):
            if (
                secondary_duration >= low_secondary_min_sec
                and (has_backchannel_candidate or has_short_reply_candidate)
            ):
                return True
            return False

        if len(text.split()) < 6:
            return has_backchannel_candidate or has_short_reply_candidate

        return True

    @staticmethod
    def _normalize_short_utterance_text(text: str) -> str:
        normalized = (text or "").strip().lower().replace("ё", "е")
        normalized = re.sub(r'["«»“”„‟\[\](){}]', " ", normalized)
        normalized = re.sub(r"[-–—]+", " ", normalized)
        normalized = re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE)
        normalized = re.sub(r"\s+", " ", normalized).strip()
        return normalized

    @classmethod
    def _is_backchannel_text(cls, text: str) -> bool:
        normalized = cls._normalize_short_utterance_text(text)
        if not normalized:
            return False

        tokens = normalized.split()
        if len(tokens) > 4:
            return False

        exact = {
            "угу",
            "ага",
            "да",
            "нет",
            "да да",
            "не не",
            "понял",
            "поняла",
            "понятно",
            "ясно",
            "слушаю",
            "алло",
            "хорошо",
            "ладно",
            "спасибо",
            "спасибо спасибо",
            "добрый день",
            "на связи",
            "все",
            "все все",
            "есть",
            "в три",
            "до свидания",
        }
        if normalized in exact:
            return True

        if (
            tokens[0] in {"да", "угу", "ага", "не", "понял", "поняла"}
            and len(tokens) <= 3
        ):
            return True

        return False

    def _has_backchannel_split_candidate(
        self,
        text: str,
        pieces: List[Dict[str, Any]],
    ) -> bool:
        if len(pieces) < 2:
            return False

        durations = [
            max(0.0, float(piece["end"]) - float(piece["start"])) for piece in pieces
        ]
        secondary_duration = sum(durations) - max(durations or [0.0])
        if secondary_duration < 0.25:
            return False

        sentence_chunks = self._split_text_into_sentence_chunks(text)
        if len(sentence_chunks) > 1 and any(
            self._is_backchannel_text(chunk) for chunk in sentence_chunks
        ):
            return True

        words = (text or "").split()
        if not words or len(words) > 4:
            return False

        prefixes = [" ".join(words[:1]), " ".join(words[:2])]
        suffixes = [" ".join(words[-1:]), " ".join(words[-2:])]
        return any(
            self._is_backchannel_text(candidate)
            for candidate in [*prefixes, *suffixes]
            if candidate.strip()
        )

    def _is_short_dialog_reply_text(self, text: str) -> bool:
        if not bool(getattr(self.config, "DIARIZATION_SHORT_REPLY_SPLIT_ENABLED", True)):
            return False

        normalized = self._normalize_short_utterance_text(text)
        if not normalized:
            return False
        if self._is_backchannel_text(normalized):
            return True

        tokens = normalized.split()
        max_words = int(getattr(self.config, "DIARIZATION_SHORT_REPLY_MAX_WORDS", 5))
        if len(tokens) > max_words:
            return False

        exact = {
            "сданные",
            "данные",
            "обычная ипотека",
            "пока не знаем",
            "пока не знаю",
            "давайте в три",
            "в районе пяти миллионов",
            "я сегодня не могу",
        }
        if normalized in exact:
            return True

        first = tokens[0]
        if first in {"нет", "есть", "спасибо", "смотрите", "давайте", "пока"}:
            return True
        if any(token in {"миллионов", "ипотека", "сданные", "строящийся"} for token in tokens):
            return True

        return False

    def _has_short_reply_split_candidate(
        self,
        text: str,
        pieces: List[Dict[str, Any]],
    ) -> bool:
        if len(pieces) < 2:
            return False

        sentence_chunks = self._split_text_into_sentence_chunks(text)
        if len(sentence_chunks) > 1 and any(
            self._is_short_dialog_reply_text(chunk) for chunk in sentence_chunks
        ):
            return True

        words = (text or "").split()
        if not words or len(words) > int(
            getattr(self.config, "DIARIZATION_SHORT_REPLY_MAX_WORDS", 5)
        ):
            return False

        return self._is_short_dialog_reply_text(text)

    def _should_attempt_word_split(
        self,
        text: str,
        pieces: List[Dict[str, Any]],
    ) -> bool:
        if len(pieces) != 2:
            return False

        durations = [
            max(0.0, float(piece["end"]) - float(piece["start"])) for piece in pieces
        ]
        total_duration = sum(durations)
        if total_duration <= 0.0:
            return False

        if min(durations) < 0.8:
            return False

        if (min(durations) / total_duration) < 0.25:
            return False

        if len(text.split()) < 8:
            return False

        return True

    @staticmethod
    def _is_reasonable_split(
        pieces: List[Dict[str, Any]],
        total_duration: float,
    ) -> bool:
        if len(pieces) < 2:
            return False

        if len(pieces) > 6:
            return False

        total_duration = max(0.0, float(total_duration))
        if total_duration <= 0.0:
            return False

        durations = [
            max(0.0, float(piece.get("end", 0.0)) - float(piece.get("start", 0.0)))
            for piece in pieces
        ]
        min_dur = min(durations)
        if min_dur < 0.2:
            return False

        if (min_dur / total_duration) < 0.05:
            return False

        return len({int(piece.get("speaker_id", 1)) for piece in pieces}) > 1

    def _is_reasonable_backchannel_split(
        self,
        pieces: List[Dict[str, Any]],
        total_duration: float,
    ) -> bool:
        if len(pieces) < 2:
            return False

        if len(pieces) > 6:
            return False

        total_duration = max(0.0, float(total_duration))
        if total_duration <= 0.0:
            return False

        unique_speakers = {int(piece.get("speaker_id", 1)) for piece in pieces}
        if len(unique_speakers) < 2:
            return False

        if not any(
            self._is_backchannel_text(str(piece.get("text", ""))) for piece in pieces
        ):
            return False

        durations = [
            max(0.0, float(piece.get("end", 0.0)) - float(piece.get("start", 0.0)))
            for piece in pieces
        ]
        min_duration = min(durations) if durations else 0.0
        if min_duration < 0.2:
            return False

        if (min_duration / total_duration) < 0.03 and min_duration < 0.6:
            return False

        return True

    def _assign_sentences_by_diarization(
        self,
        start: float,
        end: float,
        text: str,
        diarization_pieces: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        sentence_chunks = self._split_text_into_sentence_chunks(text)
        if len(sentence_chunks) <= 1:
            return []

        total_words = sum(len(chunk.split()) for chunk in sentence_chunks)
        if total_words <= 1:
            return []

        duration = max(0.0, end - start)
        if duration <= 0.0:
            return []

        pieces: List[Dict[str, Any]] = []
        cursor = start
        consumed_words = 0
        for idx, chunk in enumerate(sentence_chunks):
            chunk_words = len(chunk.split())
            if chunk_words <= 0:
                continue

            if idx == len(sentence_chunks) - 1:
                chunk_end = end
            else:
                consumed_words += chunk_words
                ratio = consumed_words / max(total_words, 1)
                chunk_end = start + (duration * ratio)
                chunk_end = min(end, max(cursor + 0.05, chunk_end))

            if chunk_end <= cursor:
                continue

            speaker_id = self._speaker_by_overlap(cursor, chunk_end, diarization_pieces)
            pieces.append(
                {
                    "start": cursor,
                    "end": chunk_end,
                    "text": chunk,
                    "speaker_id": speaker_id,
                }
            )
            cursor = chunk_end

        if len(pieces) <= 1:
            return []

        merged: List[Dict[str, Any]] = [dict(pieces[0])]
        for piece in pieces[1:]:
            prev = merged[-1]
            if prev["speaker_id"] == piece["speaker_id"]:
                prev["end"] = piece["end"]
                prev["text"] = (prev["text"] + " " + piece["text"]).strip()
            else:
                merged.append(dict(piece))

        unique_speakers = {piece["speaker_id"] for piece in merged}
        return merged if len(merged) > 1 and len(unique_speakers) > 1 else []

    @staticmethod
    def _split_text_into_sentence_chunks(text: str) -> List[str]:
        if not text:
            return []

        chunks = [
            chunk.strip()
            for chunk in re.split(r"(?<=[.!?…])\s*", text.strip())
            if chunk and chunk.strip()
        ]
        return chunks

    @staticmethod
    def _collapse_micro_turns_for_split(
        pieces: List[Dict[str, Any]],
        min_turn_sec: float,
    ) -> List[Dict[str, Any]]:
        if min_turn_sec <= 0.0 or len(pieces) < 3:
            return pieces

        compact = [
            {
                "start": float(p["start"]),
                "end": float(p["end"]),
                "speaker_id": int(p["speaker_id"]),
            }
            for p in pieces
        ]

        i = 0
        while i < len(compact):
            piece = compact[i]
            duration = piece["end"] - piece["start"]
            if duration >= min_turn_sec or len(compact) <= 1:
                i += 1
                continue

            prev_idx = i - 1 if i > 0 else None
            next_idx = i + 1 if i < len(compact) - 1 else None

            merge_prev = False
            if (
                prev_idx is not None
                and compact[prev_idx]["speaker_id"] == piece["speaker_id"]
            ):
                merge_prev = True
            elif (
                next_idx is not None
                and compact[next_idx]["speaker_id"] == piece["speaker_id"]
            ):
                merge_prev = False
            elif prev_idx is not None and next_idx is not None:
                prev_dur = compact[prev_idx]["end"] - compact[prev_idx]["start"]
                next_dur = compact[next_idx]["end"] - compact[next_idx]["start"]
                merge_prev = prev_dur >= next_dur
            elif prev_idx is not None:
                merge_prev = True
            elif next_idx is not None:
                merge_prev = False
            else:
                i += 1
                continue

            if merge_prev and prev_idx is not None:
                compact[prev_idx]["end"] = piece["end"]
                compact.pop(i)
                i = max(0, prev_idx)
                continue

            if next_idx is not None:
                compact[next_idx]["start"] = piece["start"]
                compact.pop(i)
                i = max(0, i - 1)
                continue

            i += 1

        return compact

    def _find_turn_boundaries(
        self,
        start: float,
        end: float,
        diarization_segments: List[Dict[str, Any]],
    ) -> List[Tuple[float, float, int]]:
        """Collect all unique turn boundaries within [start, end] with speaker info."""
        boundary_set: List[Tuple[float, int]] = []
        for seg in diarization_segments:
            seg_start = float(seg["start"])
            seg_end = float(seg["end"])
            sid = int(seg.get("speaker_id", 1))
            if seg_end <= start or seg_start >= end:
                continue
            boundary_set.append((max(start, seg_start), sid))
            boundary_set.append((min(end, seg_end), sid))

        boundary_set.append(
            (start, self._speaker_by_overlap(start, end, diarization_segments))
        )
        boundary_set.append(
            (end, self._speaker_by_overlap(start, end, diarization_segments))
        )

        unique_times: List[float] = []
        seen: set = set()
        for t, _ in boundary_set:
            if t not in seen:
                unique_times.append(t)
                seen.add(t)

        unique_times.sort()
        turns: List[Tuple[float, float, int]] = []
        for i in range(len(unique_times) - 1):
            t0 = unique_times[i]
            t1 = unique_times[i + 1]
            speaker = self._speaker_by_overlap(t0, t1, diarization_segments)
            turns.append((t0, t1, speaker))

        if len(unique_times) == 1:
            turns.append(
                (start, end, self._speaker_by_overlap(start, end, diarization_segments))
            )

        return turns

    def normalize_segments_for_transcript(
        self,
        segments: List[Dict[str, Any]],
        min_turn_ms: Optional[int] = None,
        merge_gap_ms: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Softer merge than senko merged_segments: preserves speaker change boundaries."""
        if min_turn_ms is None:
            min_turn_ms = int(
                getattr(self.config, "DIARIZATION_WORKER_MIN_TURN_MS", 300)
            )
        if merge_gap_ms is None:
            merge_gap_ms = int(
                getattr(self.config, "DIARIZATION_WORKER_MERGE_GAP_MS", 500)
            )
        if not segments:
            return []

        sorted_segs = sorted(
            [
                {
                    "start": float(s["start"]),
                    "end": float(s["end"]),
                    "speaker_id": int(s.get("speaker_id", 1)),
                }
                for s in segments
                if float(s.get("end", 0.0)) > float(s.get("start", 0.0))
            ],
            key=lambda x: x["start"],
        )
        if not sorted_segs:
            return []

        merged: List[Dict[str, Any]] = [dict(sorted_segs[0])]
        for seg in sorted_segs[1:]:
            prev = merged[-1]
            gap_ms = (seg["start"] - prev["end"]) * 1000.0
            if prev["speaker_id"] == seg["speaker_id"] and gap_ms <= merge_gap_ms:
                prev["end"] = max(prev["end"], seg["end"])
            else:
                merged.append(dict(seg))

        policy = str(
            getattr(self.config, "DIARIZATION_MICRO_TURN_POLICY", "merge_artifacts")
        ).strip().lower()
        is_telephony = (
            str(getattr(self.config, "PREPROCESSING_PROFILE", "minimal")) == "telephony"
        )
        if is_telephony and policy == "merge_artifacts":
            policy = "preserve"

        # suppress short A-B-A ping-pong artifacts
        i = 1
        while policy != "preserve" and i < len(merged) - 1:
            prev = merged[i - 1]
            cur = merged[i]
            nxt = merged[i + 1]
            cur_ms = (cur["end"] - cur["start"]) * 1000.0
            gap_prev_ms = (cur["start"] - prev["end"]) * 1000.0
            gap_next_ms = (nxt["start"] - cur["end"]) * 1000.0
            if (
                prev["speaker_id"] == nxt["speaker_id"]
                and cur["speaker_id"] != prev["speaker_id"]
                and cur_ms <= min_turn_ms
                and gap_prev_ms <= merge_gap_ms
                and gap_next_ms <= merge_gap_ms
            ):
                if policy == "aggressive" or cur_ms <= (min_turn_ms * 0.75):
                    prev["end"] = nxt["end"]
                    merged.pop(i + 1)
                    merged.pop(i)
                    continue
                i += 1
                continue
            i += 1

        for seg in merged:
            seg["start"] = round(float(seg["start"]), 3)
            seg["end"] = round(float(seg["end"]), 3)
            seg["speaker"] = f"SPEAKER {int(seg['speaker_id'])}"
        return merged

    def build_output_variants(
        self,
        assigned_segments: List[Dict[str, Any]],
        raw_text: str,
        normalized_text: str,
    ) -> Dict[str, Any]:
        merged_segments = self._merge_consecutive_assigned_segments(assigned_segments)
        speaker_lines: List[str] = []
        speaker_ts_lines: List[str] = []
        for seg in merged_segments:
            speaker = seg.get("speaker", "SPEAKER 1")
            text = seg.get("text") or ""
            speaker_lines.append(f"{speaker}: {text}")
            speaker_ts_lines.append(
                f"[{self._fmt_ts(seg['start'])} - {self._fmt_ts(seg['end'])}] {speaker}: {text}"
            )

        return {
            "raw_text": raw_text or "",
            "normalized_text": normalized_text or "",
            "speaker_text": "\n".join(speaker_lines).strip(),
            "speaker_text_with_timestamps": "\n".join(speaker_ts_lines).strip(),
            "segments": assigned_segments,
            "merged_segments": merged_segments,
            "variants": {
                "raw": raw_text or "",
                "normalized": normalized_text or "",
                "speaker_plain": "\n".join(speaker_lines).strip(),
                "speaker_timestamps": "\n".join(speaker_ts_lines).strip(),
                "segments_json": assigned_segments,
                "segments_merged_json": merged_segments,
            },
        }

    def _speaker_by_overlap(
        self,
        start: float,
        end: float,
        diarization_segments: List[Dict[str, Any]],
    ) -> int:
        best_speaker = 1
        best_overlap = -1.0
        for seg in diarization_segments:
            ov = max(0.0, min(end, seg["end"]) - max(start, seg["start"]))
            if ov > best_overlap:
                best_overlap = ov
                best_speaker = int(seg.get("speaker_id", 1))
        return best_speaker

    @staticmethod
    def _fmt_ts(seconds: float) -> str:
        total_ms = int(round(seconds * 1000))
        mins = total_ms // 60000
        secs = (total_ms % 60000) // 1000
        ms = total_ms % 1000
        return f"{mins:02d}:{secs:02d}.{ms:03d}"

    @staticmethod
    def _merge_consecutive_assigned_segments(
        assigned_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        if not assigned_segments:
            return []

        merged: List[Dict[str, Any]] = []
        for seg in assigned_segments:
            text = str(seg.get("text") or "").strip()
            if not text:
                continue

            current = {
                "start": round(float(seg.get("start", 0.0)), 3),
                "end": round(float(seg.get("end", 0.0)), 3),
                "text": text,
                "speaker_id": int(seg.get("speaker_id", 1)),
                "speaker": str(
                    seg.get("speaker", f"SPEAKER {int(seg.get('speaker_id', 1))}")
                ),
            }
            if merged and merged[-1]["speaker_id"] == current["speaker_id"]:
                merged[-1]["end"] = current["end"]
                merged[-1]["text"] = (
                    merged[-1]["text"] + " " + current["text"]
                ).strip()
            else:
                merged.append(current)

        return merged

    @staticmethod
    def build_output_variants_fallback(
        asr_segments: List[Dict[str, Any]],
        raw_text: str,
        normalized_text: str,
    ) -> Dict[str, Any]:
        """Формирует output_variants при падении диаризации (все сегменты -> SPEAKER 1)."""
        assigned = []
        for s in asr_segments:
            text = (s.get("text") or "").strip()
            if not text:
                continue
            assigned.append(
                {
                    "start": s["start"],
                    "end": s["end"],
                    "text": text,
                    "speaker_id": 1,
                    "speaker": "SPEAKER 1",
                }
            )
        merged_segments = (
            SpeakerDiarizationService._merge_consecutive_assigned_segments(assigned)
        )
        speaker_lines: List[str] = []
        speaker_ts_lines: List[str] = []
        for seg in merged_segments:
            sp = seg["speaker"]
            text = seg.get("text") or ""
            speaker_lines.append(f"{sp}: {text}")
            speaker_ts_lines.append(
                f"[{SpeakerDiarizationService._fmt_ts(seg['start'])} - {SpeakerDiarizationService._fmt_ts(seg['end'])}] {sp}: {text}"
            )
        return {
            "raw_text": raw_text or "",
            "normalized_text": normalized_text or "",
            "speaker_text": "\n".join(speaker_lines).strip(),
            "speaker_text_with_timestamps": "\n".join(speaker_ts_lines).strip(),
            "segments": assigned,
            "merged_segments": merged_segments,
            "variants": {
                "raw": raw_text or "",
                "normalized": normalized_text or "",
                "speaker_plain": "\n".join(speaker_lines).strip(),
                "speaker_timestamps": "\n".join(speaker_ts_lines).strip(),
                "segments_json": assigned,
                "segments_merged_json": merged_segments,
            },
        }

    def _collapse_to_n_speakers(
        self, segments: List[Dict[str, Any]], target_speakers: int
    ) -> List[Dict[str, Any]]:
        if not segments:
            return []
        if target_speakers <= 0:
            return segments
        totals: Dict[int, float] = {}
        for s in segments:
            sid = int(s["speaker_id"])
            totals[sid] = totals.get(sid, 0.0) + max(
                0.0, float(s["end"]) - float(s["start"])
            )
        top = sorted(totals.items(), key=lambda x: x[1], reverse=True)[:target_speakers]
        if len(top) <= 1:
            return segments
        main_ids = {speaker_id for speaker_id, _ in top}
        remap = {speaker_id: idx + 1 for idx, (speaker_id, _) in enumerate(top)}
        fallback = top[0][0]
        collapsed: List[Dict[str, Any]] = []
        for s in segments:
            sid = int(s["speaker_id"])
            final_sid = sid if sid in main_ids else fallback
            mapped = remap.get(final_sid, 1)
            collapsed.append(
                {
                    "start": s["start"],
                    "end": s["end"],
                    "speaker_id": mapped,
                    "speaker": f"SPEAKER {mapped}",
                }
            )
        return collapsed

    @staticmethod
    def _auto_numba_jit_guard() -> bool:
        """На ARM64 numba/llvmlite падает — выставляем NUMBA_DISABLE_JIT до импорта senko."""
        arch = platform.machine().lower()
        is_arm64 = "aarch64" in arch or "arm64" in arch
        if is_arm64 and os.environ.get("NUMBA_DISABLE_JIT") != "1":
            os.environ["NUMBA_DISABLE_JIT"] = "1"
        return is_arm64

    def _patch_senko_params(self) -> None:
        """Monkey-patch параметры VAD и слияния сегментов в senko для лучшего разделения спикеров."""
        vad_threshold = float(getattr(self.config, "DIARIZATION_VAD_THRESHOLD", 0.45))
        vad_min_silence_ms = int(
            getattr(self.config, "DIARIZATION_VAD_MIN_SILENCE_MS", 50)
        )
        vad_min_speech_ms = int(
            getattr(self.config, "DIARIZATION_VAD_MIN_SPEECH_MS", 150)
        )
        merge_gap_sec = float(getattr(self.config, "DIARIZATION_MERGE_GAP_SEC", 1.5))
        min_segment_sec = float(
            getattr(self.config, "DIARIZATION_MIN_SEGMENT_SEC", 0.3)
        )

        diarizer = self.senko_diarizer

        original_perform_vad = diarizer._perform_vad

        def patched_perform_vad(wav_path):
            if diarizer.vad_model_type != "silero":
                return original_perform_vad(wav_path)
            diarizer._set_torch_num_threads(1)
            wav = diarizer.read_audio_silero(wav_path)
            speech_timestamps = diarizer.get_speech_timestamps_silero(
                wav,
                diarizer.vad_model_silero,
                threshold=vad_threshold,
                min_speech_duration_ms=vad_min_speech_ms,
                min_silence_duration_ms=vad_min_silence_ms,
                return_seconds=False,
            )
            sample_rate = 16000
            segments = []
            for ts in speech_timestamps:
                start_sec = float(ts["start"]) / sample_rate
                end_sec = float(ts["end"]) / sample_rate
                segments.append((start_sec, end_sec))
            diarizer._set_torch_num_threads()
            return segments

        diarizer._perform_vad = patched_perform_vad

        def patched_merge_segments(segments):
            merged_segments = []
            current_segment = None
            for segment in segments:
                if current_segment is None:
                    current_segment = dict(segment)
                else:
                    if (
                        current_segment["speaker"] == segment["speaker"]
                        and segment["start"] - current_segment["end"] <= merge_gap_sec
                    ):
                        current_segment["end"] = segment["end"]
                    else:
                        merged_segments.append(current_segment)
                        current_segment = dict(segment)
            if current_segment is not None:
                merged_segments.append(current_segment)

            i = 0
            while i < len(merged_segments):
                segment = merged_segments[i]
                if segment["end"] - segment["start"] <= min_segment_sec:
                    if i > 0 and i < len(merged_segments) - 1:
                        prev_segment = merged_segments[i - 1]
                        next_segment = merged_segments[i + 1]
                        if prev_segment["speaker"] == next_segment["speaker"]:
                            prev_segment["end"] = next_segment["end"]
                            merged_segments.pop(i + 1)
                    merged_segments.pop(i)
                else:
                    i += 1

            return merged_segments

        diarizer._merge_segments = patched_merge_segments

        self.logger.info(
            "Senko patched: vad_threshold=%.2f, min_silence=%dms, min_speech=%dms, merge_gap=%.1fs, min_seg=%.2fs",
            vad_threshold,
            vad_min_silence_ms,
            vad_min_speech_ms,
            merge_gap_sec,
            min_segment_sec,
        )

    def _init_pyannote_rs(self) -> None:
        from services.pyannote_rs_diarization import PyannoteRSDiarizationService

        self.pyannote_rs_service = PyannoteRSDiarizationService(self.config)
        self.logger.info(
            "Инициализирован pyannote-rs (ONNX fast) backend (binary=%s, "
            "фактический pipeline: segmentation-3.0.onnx + wespeaker CAM++)",
            getattr(self.config, "PYANNOTE_RS_BINARY", "pyannote-rs"),
        )

    def _init_pyannote_audio(self) -> None:
        from services.pyannote_audio_diarization import PyannoteAudioDiarizationService

        self.pyannote_audio_service = PyannoteAudioDiarizationService(self.config)
        self.logger.info(
            "Инициализирован pyannote.audio backend (model=%s, device=%s, exclusive=%s)",
            getattr(
                self.config,
                "PYANNOTE_AUDIO_MODEL_ID",
                "pyannote/speaker-diarization-community-1",
            ),
            getattr(self.config, "PYANNOTE_AUDIO_DEVICE", "auto"),
            getattr(self.config, "PYANNOTE_AUDIO_USE_EXCLUSIVE", True),
        )

    def _init_wespeaker(self) -> None:
        from services.wespeaker_diarization import WeSpeakerDiarizationService

        self.wespeaker_service = WeSpeakerDiarizationService(self.config)
        self.logger.info(
            "Инициализирован WeSpeaker backend (model=%s, clustering=%s)",
            getattr(self.config, "WESPEAKER_MODEL", "english"),
            getattr(self.config, "WESPEAKER_CLUSTERING", "agglomerative"),
        )

    def _init_senko(self) -> None:
        is_arm64 = self._auto_numba_jit_guard()
        device = getattr(self.config, "DIARIZATION_DEVICE", "auto")
        if device == "auto" and not torch.cuda.is_available():
            device = "cpu"
        vad_param = "silero"
        warmup_param = (
            bool(getattr(self.config, "SENKO_WARMUP", False)) and not is_arm64
        )
        senko_ver = "?"
        try:
            # Monkey-patch silero_vad чтобы senko использовал ONNX вместо сломанного TorchScript
            try:
                import silero_vad

                _orig_load = silero_vad.load_silero_vad
                silero_vad.load_silero_vad = lambda onnx=False, opset_version=16: (
                    _orig_load(onnx=True, opset_version=opset_version)
                )
                self.logger.info("Diarization: patched silero_vad to force ONNX mode")
            except Exception:
                pass

            import senko

            senko_ver = getattr(senko, "__version__", "?")
            diarizer_kw: Dict[str, Any] = {
                "device": device,
                "vad": vad_param,
                "warmup": warmup_param,
                "quiet": True,
            }
            mer_cos = getattr(self.config, "DIARIZATION_MER_COS", 0.9)
            if mer_cos is not None and 0 < mer_cos <= 1:
                diarizer_kw["mer_cos"] = mer_cos
                self.logger.info(
                    "Senko Diarizer: mer_cos=%.3f (reduce over-merging)", mer_cos
                )
            self.senko_diarizer = senko.Diarizer(**diarizer_kw)

            self._patch_senko_params()
        except Exception as e:
            arch = platform.machine().lower()
            hint = ""
            if "aarch64" in arch or "arm64" in arch:
                hint = " На ARM64 попробуйте TORCH_VARIANT=cpu при установке (./scripts/install_local.sh)."
            self.logger.error(
                "Senko init failed: arch=%r platform=%r torch=%r senko=%r device=%r: %s.%s",
                platform.machine(),
                sys.platform,
                torch.__version__,
                senko_ver,
                device,
                e,
                hint,
                exc_info=True,
            )
            raise RuntimeError(
                f"Ошибка инициализации senko ({e}).{hint} "
                "Проверка: python scripts/smoke_senko.py"
            ) from e
        self.logger.info(
            "Инициализирован senko diarization (arch=%s, device=%s, vad=%s, warmup=%s)",
            platform.machine(),
            device,
            vad_param,
            warmup_param,
        )
