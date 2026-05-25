from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
from pydub import AudioSegment
from silero_vad import get_speech_timestamps, load_silero_vad, read_audio

from config.config import Config
from logger import NestLogger


@dataclass
class VadResult:
    segments_sec: List[Tuple[float, float]] = field(default_factory=list)
    segments_ms: List[Tuple[int, int]] = field(default_factory=list)
    speech_ratio: float = 0.0
    threshold_used: float = 0.0
    params_used: Dict[str, Any] = field(default_factory=dict)
    fallbacks: List[str] = field(default_factory=list)
    coverage_gaps: List[Tuple[float, float]] = field(default_factory=list)
    quality_flags: List[str] = field(default_factory=list)


class VadService:
    _model_cache: Dict[str, Any] = {}
    _model_cache_lock = threading.Lock()
    _inference_lock = threading.Lock()

    def __init__(self, config: Config, logger: Optional[NestLogger] = None):
        self.config = config
        self.logger = logger or NestLogger(
            name='VadService',
            level=config.LOG_LEVEL,
            context='VAD',
        )
        self.sample_rate = 16000

    @staticmethod
    def _normalize_profile(profile: str) -> str:
        value = str(profile or 'auto').strip().lower()
        if value in ('minimal', 'telephony', 'poor_quality'):
            return value
        return 'auto'

    @staticmethod
    def _segments_to_sec(segments_ms: List[Tuple[int, int]]) -> List[Tuple[float, float]]:
        return [
            (round(start / 1000.0, 3), round(end / 1000.0, 3))
            for start, end in segments_ms
            if end > start
        ]

    def _resolve_profile(self, profile: str, hints: Optional[Dict[str, Any]] = None) -> str:
        normalized = self._normalize_profile(profile)
        if normalized != 'auto':
            return normalized

        hint_profile = str((hints or {}).get('preprocessing_profile') or '').strip().lower()
        if hint_profile in ('minimal', 'telephony', 'poor_quality'):
            return hint_profile

        cfg_profile = self._normalize_profile(getattr(self.config, 'VAD_PROFILE', 'auto'))
        if cfg_profile != 'auto':
            return cfg_profile

        preprocessing_profile = str(
            getattr(self.config, 'PREPROCESSING_PROFILE', 'minimal')
        ).strip().lower()
        if preprocessing_profile in ('minimal', 'telephony', 'poor_quality'):
            return preprocessing_profile
        return 'minimal'

    @staticmethod
    def _parse_thresholds(raw: str) -> List[float]:
        values: List[float] = []
        for token in (raw or '').split(','):
            token = token.strip()
            if not token:
                continue
            try:
                value = float(token)
            except Exception:
                continue
            value = max(0.05, min(0.95, value))
            if value not in values:
                values.append(value)
        return values

    def _resolve_thresholds(self, profile: str) -> List[float]:
        configured = self._parse_thresholds(str(getattr(self.config, 'VAD_THRESHOLDS', '')))
        if configured:
            if profile == 'telephony':
                return sorted(set(configured + [0.35, 0.3]))
            if profile == 'poor_quality':
                return sorted(set(configured + [0.32, 0.28]))
            return configured

        if profile == 'telephony':
            return [0.5, 0.4, 0.3]
        if profile == 'poor_quality':
            return [0.45, 0.35, 0.25]
        return [0.5, 0.4]

    def _load_model(self) -> Any:
        use_onnx = bool(getattr(self.config, 'USE_VAD_ONNX', True))
        cache_key = 'onnx' if use_onnx else 'torch'
        with self._model_cache_lock:
            if cache_key in self._model_cache:
                return self._model_cache[cache_key]

            try:
                model = load_silero_vad(onnx=use_onnx, opset_version=16)
                self.logger.info('VadService: модель загружена (onnx=%s)', use_onnx)
            except Exception as exc:
                if use_onnx:
                    self.logger.warn(
                        'VadService: ONNX VAD недоступен (%s), fallback на torch',
                        exc,
                    )
                    model = load_silero_vad(onnx=False)
                else:
                    raise

            if hasattr(model, 'to'):
                model.to('cpu')
            self._model_cache[cache_key] = model
            return model

    def _to_float_samples(
        self,
        audio_input: str | AudioSegment | torch.Tensor,
        sampling_rate: int = 16000,
    ) -> Tuple[torch.Tensor, int]:
        if isinstance(audio_input, str):
            wav = read_audio(audio_input)
            if not isinstance(wav, torch.Tensor):
                wav = torch.tensor(wav, dtype=torch.float32)
            return wav.float(), self.sample_rate

        if isinstance(audio_input, AudioSegment):
            audio = audio_input
            if audio.channels > 1:
                audio = audio.set_channels(1)
            if audio.frame_rate != self.sample_rate:
                audio = audio.set_frame_rate(self.sample_rate)
            samples = torch.tensor(audio.get_array_of_samples(), dtype=torch.float32)
            samples = samples / float(1 << (8 * audio.sample_width - 1))
            return samples, self.sample_rate

        if isinstance(audio_input, torch.Tensor):
            wav = audio_input.detach().float().cpu().flatten()
            return wav, int(sampling_rate or self.sample_rate)

        raise TypeError(f'Неподдерживаемый тип audio_input: {type(audio_input)!r}')

    @staticmethod
    def _merge_close_segments(
        segments_ms: List[Tuple[int, int]],
        merge_gap_ms: int,
    ) -> List[Tuple[int, int]]:
        if not segments_ms:
            return []
        ordered = sorted(segments_ms, key=lambda x: x[0])
        merged: List[Tuple[int, int]] = [ordered[0]]
        for start, end in ordered[1:]:
            prev_start, prev_end = merged[-1]
            if start - prev_end <= merge_gap_ms:
                merged[-1] = (prev_start, max(prev_end, end))
            else:
                merged.append((start, end))
        return merged

    @staticmethod
    def _pad_segments(
        segments_ms: List[Tuple[int, int]],
        pad_ms: int,
        total_ms: int,
    ) -> List[Tuple[int, int]]:
        if not segments_ms or pad_ms <= 0:
            return segments_ms
        padded = [
            (max(0, start - pad_ms), min(total_ms, end + pad_ms))
            for start, end in segments_ms
            if end > start
        ]
        return VadService._merge_close_segments(padded, merge_gap_ms=pad_ms)

    @staticmethod
    def _coverage_ratio(segments_ms: List[Tuple[int, int]], total_ms: int) -> float:
        if total_ms <= 0:
            return 0.0
        speech = sum(max(0, end - start) for start, end in segments_ms)
        return min(1.0, speech / float(total_ms))

    @staticmethod
    def _fragment_rate(segments_ms: List[Tuple[int, int]], total_ms: int) -> float:
        if total_ms <= 0:
            return 0.0
        total_min = max(total_ms / 60000.0, 1e-6)
        return len(segments_ms) / total_min

    def _score_segments(self, segments_ms: List[Tuple[int, int]], total_ms: int) -> float:
        coverage = self._coverage_ratio(segments_ms, total_ms)
        fragments = self._fragment_rate(segments_ms, total_ms)
        fragment_limit = float(getattr(self.config, 'VAD_MAX_FRAGMENT_RATE', 140.0))
        min_cov = float(getattr(self.config, 'VAD_MIN_COVERAGE_RATIO', 0.03))

        coverage_score = min(1.0, coverage / max(min_cov, 1e-6))
        if fragments <= fragment_limit:
            fragment_score = 1.0
        else:
            fragment_score = max(0.0, 1.0 - (fragments - fragment_limit) / fragment_limit)
        return 0.75 * coverage_score + 0.25 * fragment_score

    def _silero_segments(
        self,
        samples: torch.Tensor,
        threshold: float,
        sampling_rate: int,
        min_speech_ms: int,
        min_silence_ms: int,
    ) -> List[Tuple[int, int]]:
        model = self._load_model()
        with self._inference_lock:
            ts = get_speech_timestamps(
                samples,
                model,
                threshold=float(threshold),
                sampling_rate=int(sampling_rate),
                min_speech_duration_ms=int(min_speech_ms),
                min_silence_duration_ms=int(min_silence_ms),
                window_size_samples=512,
            )

        out: List[Tuple[int, int]] = []
        for item in ts:
            start = int(float(item.get('start', 0)) / sampling_rate * 1000.0)
            end = int(float(item.get('end', 0)) / sampling_rate * 1000.0)
            if end > start:
                out.append((start, end))
        return out

    def _energy_fallback_segments(
        self,
        samples: torch.Tensor,
        sampling_rate: int,
        min_speech_ms: int,
        min_silence_ms: int,
    ) -> List[Tuple[int, int]]:
        if samples.numel() == 0:
            return []

        arr = samples.detach().cpu().numpy().astype(np.float64)
        frame_ms = 30
        hop_ms = 15
        frame = max(1, int(sampling_rate * frame_ms / 1000))
        hop = max(1, int(sampling_rate * hop_ms / 1000))
        if arr.size < frame:
            return []

        energies: List[float] = []
        starts: List[int] = []
        for idx in range(0, arr.size - frame + 1, hop):
            window = arr[idx : idx + frame]
            energies.append(float(np.sqrt(np.mean(window**2))))
            starts.append(idx)

        if not energies:
            return []

        e = np.array(energies)
        noise_floor = float(np.percentile(e, 20))
        speech_level = float(np.percentile(e, 75))
        threshold = noise_floor + (speech_level - noise_floor) * 0.35
        mask = e >= threshold

        min_speech_frames = max(1, int(min_speech_ms / hop_ms))
        min_silence_frames = max(1, int(min_silence_ms / hop_ms))

        segments: List[Tuple[int, int]] = []
        start_f: Optional[int] = None
        silence_run = 0

        for i, is_speech in enumerate(mask):
            if is_speech:
                if start_f is None:
                    start_f = i
                silence_run = 0
                continue

            if start_f is None:
                continue
            silence_run += 1
            if silence_run >= min_silence_frames:
                end_f = i - silence_run + 1
                if (end_f - start_f) >= min_speech_frames:
                    start_ms = int(starts[start_f] / sampling_rate * 1000)
                    end_ms = int(starts[min(end_f, len(starts) - 1)] / sampling_rate * 1000)
                    if end_ms > start_ms:
                        segments.append((start_ms, end_ms))
                start_f = None
                silence_run = 0

        if start_f is not None:
            end_f = len(mask) - 1
            if (end_f - start_f) >= min_speech_frames:
                start_ms = int(starts[start_f] / sampling_rate * 1000)
                end_ms = int(arr.size / sampling_rate * 1000)
                if end_ms > start_ms:
                    segments.append((start_ms, end_ms))

        return segments

    @staticmethod
    def _coverage_gaps(
        segments_ms: List[Tuple[int, int]],
        total_ms: int,
    ) -> List[Tuple[float, float]]:
        if total_ms <= 0:
            return []
        if not segments_ms:
            return [(0.0, round(total_ms / 1000.0, 3))]

        ordered = sorted(segments_ms, key=lambda x: x[0])
        gaps: List[Tuple[float, float]] = []
        cursor = 0
        for start, end in ordered:
            if start > cursor:
                gap_sec = (cursor / 1000.0, start / 1000.0)
                if (gap_sec[1] - gap_sec[0]) >= 1.0:
                    gaps.append((round(gap_sec[0], 3), round(gap_sec[1], 3)))
            cursor = max(cursor, end)
        if cursor < total_ms:
            gap_sec = (cursor / 1000.0, total_ms / 1000.0)
            if (gap_sec[1] - gap_sec[0]) >= 1.0:
                gaps.append((round(gap_sec[0], 3), round(gap_sec[1], 3)))
        return gaps

    def detect_speech(
        self,
        audio_input: str | AudioSegment | torch.Tensor,
        profile: str = 'auto',
        purpose: str = 'asr',
        hints: Optional[Dict[str, Any]] = None,
        sampling_rate: int = 16000,
    ) -> VadResult:
        hints = hints or {}
        active_profile = self._resolve_profile(profile, hints)
        samples, sr = self._to_float_samples(audio_input, sampling_rate=sampling_rate)
        total_ms = int(samples.numel() / max(sr, 1) * 1000)

        seg_params = dict(hints.get('segmentation_params') or {})
        if purpose == 'asr':
            min_speech_ms = int(seg_params.get('min_segment_len', 500))
            min_silence_ms = int(seg_params.get('min_silence_len', 1000))
            merge_gap_ms = int(seg_params.get('vad_merge_gap_ms', 500))
        else:
            min_speech_ms = int(getattr(self.config, 'DIARIZATION_VAD_MIN_SPEECH_MS', 250))
            min_silence_ms = int(getattr(self.config, 'DIARIZATION_VAD_MIN_SILENCE_MS', 120))
            merge_gap_ms = int(getattr(self.config, 'VAD_MERGE_GAP_MS', 500))

        if active_profile == 'telephony':
            min_speech_ms = min(min_speech_ms, int(getattr(self.config, 'ASR_TELEPHONY_MIN_SEGMENT_MS', 300)))
            min_silence_ms = min(min_silence_ms, int(getattr(self.config, 'ASR_TELEPHONY_MIN_SILENCE_MS', 350)))
            merge_gap_ms = min(merge_gap_ms, int(getattr(self.config, 'ASR_TELEPHONY_MERGE_GAP_MS', 200)))
        elif active_profile == 'poor_quality':
            min_speech_ms = min(min_speech_ms, 260)
            min_silence_ms = min(min_silence_ms, 220)

        pad_ms = int(getattr(self.config, 'VAD_SPEECH_PAD_MS', 120))
        forced_threshold = hints.get('force_threshold')
        thresholds = self._resolve_thresholds(active_profile)
        if forced_threshold is not None:
            try:
                thresholds = [max(0.05, min(0.95, float(forced_threshold)))]
            except Exception:
                pass
        adaptive_enabled = bool(getattr(self.config, 'VAD_ADAPTIVE_ENABLED', True))
        if not adaptive_enabled and thresholds:
            thresholds = thresholds[:1]

        attempts: List[Dict[str, Any]] = []
        best_segments: List[Tuple[int, int]] = []
        best_threshold = thresholds[0] if thresholds else 0.5
        best_score = -1.0

        for threshold in thresholds:
            silero_segments = self._silero_segments(
                samples=samples,
                threshold=float(threshold),
                sampling_rate=sr,
                min_speech_ms=min_speech_ms,
                min_silence_ms=min_silence_ms,
            )
            silero_segments = self._merge_close_segments(silero_segments, merge_gap_ms)
            silero_segments = self._pad_segments(silero_segments, pad_ms, total_ms)
            score = self._score_segments(silero_segments, total_ms)
            attempts.append(
                {
                    'threshold': round(float(threshold), 3),
                    'segments': len(silero_segments),
                    'speech_ratio': round(self._coverage_ratio(silero_segments, total_ms), 4),
                    'fragments_per_min': round(self._fragment_rate(silero_segments, total_ms), 3),
                    'score': round(score, 4),
                }
            )
            if score > best_score:
                best_score = score
                best_segments = silero_segments
                best_threshold = float(threshold)

        fallbacks: List[str] = []
        min_cov = float(getattr(self.config, 'VAD_MIN_COVERAGE_RATIO', 0.03))
        use_energy_fallback = bool(
            getattr(self.config, 'VAD_ENERGY_FALLBACK_ENABLED', True)
        )
        best_coverage = self._coverage_ratio(best_segments, total_ms)
        if use_energy_fallback and (not best_segments or best_coverage < min_cov):
            energy_segments = self._energy_fallback_segments(
                samples=samples,
                sampling_rate=sr,
                min_speech_ms=min_speech_ms,
                min_silence_ms=min_silence_ms,
            )
            energy_segments = self._merge_close_segments(energy_segments, merge_gap_ms)
            energy_segments = self._pad_segments(energy_segments, pad_ms, total_ms)
            energy_score = self._score_segments(energy_segments, total_ms)
            if energy_score > best_score:
                best_segments = energy_segments
                best_score = energy_score
                best_threshold = -1.0
                fallbacks.append('energy_vad')

        speech_ratio = self._coverage_ratio(best_segments, total_ms)
        quality_flags: List[str] = []
        if speech_ratio < min_cov:
            quality_flags.append('low_coverage')
        if self._fragment_rate(best_segments, total_ms) > float(
            getattr(self.config, 'VAD_MAX_FRAGMENT_RATE', 140.0)
        ):
            quality_flags.append('high_fragmentation')
        if not best_segments:
            quality_flags.append('no_speech_detected')
        if fallbacks:
            quality_flags.append('fallback_used')

        return VadResult(
            segments_sec=self._segments_to_sec(best_segments),
            segments_ms=best_segments,
            speech_ratio=round(speech_ratio, 4),
            threshold_used=round(best_threshold, 3),
            params_used={
                'profile': active_profile,
                'purpose': purpose,
                'min_speech_ms': int(min_speech_ms),
                'min_silence_ms': int(min_silence_ms),
                'merge_gap_ms': int(merge_gap_ms),
                'pad_ms': int(pad_ms),
                'thresholds': thresholds,
                'attempts': attempts,
            },
            fallbacks=fallbacks,
            coverage_gaps=self._coverage_gaps(best_segments, total_ms),
            quality_flags=quality_flags,
        )
