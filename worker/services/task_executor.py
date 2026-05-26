"""
Исполнитель транскрибации.

Не зависит от WS или API. Принимает параметры задачи, возвращает результат.
"""

from __future__ import annotations

import asyncio
import os
import platform
import re
import statistics
import threading
import time
from typing import Any, Callable, Coroutine, Dict, List, Optional


def _auto_numba_jit_guard() -> None:
    arch = platform.machine().lower()
    if ("aarch64" in arch or "arm64" in arch) and os.environ.get(
        "NUMBA_DISABLE_JIT"
    ) != "1":
        os.environ["NUMBA_DISABLE_JIT"] = "1"


_auto_numba_jit_guard()

import torch

from config.config import Config
from logger import NestLogger
from services.giga_am import AudioTranscriberGigaAM
from services.speaker_diarization import (
    SpeakerDiarizationService,
)
from services.audio_utils import prepare_common_wav
from services.speaker_role_labeler import SpeakerRoleLabeler
from pydub import AudioSegment

config = Config()
logger = NestLogger(name="TaskExecutor", level=config.LOG_LEVEL, context="TaskExecutor")

_transcribers: Dict[str, AudioTranscriberGigaAM] = {}
_transcribers_lock = threading.Lock()
_speaker_diarizer: Optional[SpeakerDiarizationService] = None
_speaker_diarizer_lock = threading.Lock()
_runtime_limits: Dict[str, Any] = {}
_diarization_semaphore: Optional[threading.Semaphore] = None
_diarization_semaphore_lock = threading.Lock()


def _get_diarization_semaphore() -> threading.Semaphore:
    """Semphore limiting concurrent diarize() calls on CPU."""
    global _diarization_semaphore
    with _diarization_semaphore_lock:
        if _diarization_semaphore is None:
            max_par = max(1, get_runtime_limits().get("diarization_max_parallel", 1))
            _diarization_semaphore = threading.Semaphore(max_par)
    return _diarization_semaphore


def init_torch() -> None:
    """Настроить torch threads на основе вычисленных runtime_limits.

    Вызывается один раз при старте процесса.
    """
    global _runtime_limits
    _runtime_limits = Config.compute_runtime_limits()

    if not torch.cuda.is_available():
        n_cpu = _runtime_limits["cpu_count"]
        cpu_budget = _runtime_limits.get("cpu_budget", n_cpu)
        max_jobs = _runtime_limits["max_concurrent_jobs"]
        per_job_threads = _runtime_limits["torch_threads_per_job"]
        cpu_threads = _runtime_limits.get("torch_global_threads", per_job_threads)

        torch.set_num_threads(cpu_threads)
        if (
            hasattr(torch, "set_num_interop_threads")
            and config.TORCH_NUM_INTEROP_THREADS is not None
        ):
            torch.set_num_interop_threads(config.TORCH_NUM_INTEROP_THREADS)

        logger.info(
            f"PyTorch CPU threads: global={cpu_threads}, "
            f"per_job_target={per_job_threads}, cpu_budget={cpu_budget}, "
            f"cpu_count={n_cpu}, max_jobs={max_jobs}"
        )


def get_runtime_limits() -> Dict[str, Any]:
    """Returns cached runtime limits computed at startup."""
    global _runtime_limits
    if not _runtime_limits:
        _runtime_limits = Config.compute_runtime_limits()
    return _runtime_limits


async def _get_or_load_transcriber(model_type: str) -> AudioTranscriberGigaAM:
    if model_type in _transcribers:
        return _transcribers[model_type]
    with _transcribers_lock:
        if model_type in _transcribers:
            return _transcribers[model_type]
        t = await asyncio.get_event_loop().run_in_executor(
            None, lambda: AudioTranscriberGigaAM(config, model_type=model_type)
        )
        _transcribers[model_type] = t
    logger.info(f"Модель {model_type} загружена и кэширована")
    return t


async def _get_or_load_diarizer() -> SpeakerDiarizationService:
    """Загружает diarizer один раз. Семафор диаризации — внутри SpeakerDiarizationService."""
    global _speaker_diarizer
    if _speaker_diarizer is not None:
        return _speaker_diarizer

    def _create():
        return SpeakerDiarizationService(config)

    with _speaker_diarizer_lock:
        if _speaker_diarizer is not None:
            return _speaker_diarizer
        _speaker_diarizer = await asyncio.get_event_loop().run_in_executor(
            None, _create
        )
    logger.info(
        f"Сервис диаризации загружен (backend={getattr(config, 'DIARIZATION_BACKEND', 'senko')})"
    )
    return _speaker_diarizer


async def preload_models():
    """Предзагрузить модели при старте: MODEL_TYPE (дефолтная) + PRELOAD_MODELS + diarizer."""
    to_load = list(Config.parse_preload_models())
    default = config.MODEL_TYPE
    if default not in to_load and default in config.ASR_MODELS:
        to_load.insert(0, default)
    if "v3_e2e_rnnt" not in to_load and "v3_e2e_rnnt" in config.ASR_MODELS:
        to_load.append("v3_e2e_rnnt")
    for m in to_load:
        if m in config.ASR_MODELS:
            await _get_or_load_transcriber(m)
        else:
            logger.warn(f"Модель {m} не в ASR_MODELS, пропуск")
    if getattr(config, "DIARIZATION_ENABLED", True):
        await _get_or_load_diarizer()
        logger.info(
            f"Диаризатор предзагружен (backend={getattr(config, 'DIARIZATION_BACKEND', 'senko')})"
        )


async def close_models():
    with _transcribers_lock:
        for t in _transcribers.values():
            try:
                t.close()
            except Exception:
                pass
        _transcribers.clear()
    global _speaker_diarizer
    with _speaker_diarizer_lock:
        _speaker_diarizer = None


def _has_overlapping_segments(segments: list) -> bool:
    """Проверяет, есть ли перекрывающиеся сегменты (стерео-сплит случай)."""
    if len(segments) < 2:
        return False
    sorted_segs = sorted(segments, key=lambda x: x["start"])
    for i in range(1, len(sorted_segs)):
        prev_end = float(sorted_segs[i - 1]["end"])
        curr_start = float(sorted_segs[i]["start"])
        if curr_start < prev_end:
            return True
    return False


def _clip_overlapping_segments(segments: list) -> list:
    """Обрезает перекрытия между соседними сегментами разных спикеров."""
    if len(segments) < 2:
        return segments
    sorted_segs = sorted(segments, key=lambda x: x["start"])
    clipped = [dict(sorted_segs[0])]
    for i in range(1, len(sorted_segs)):
        prev = clipped[-1]
        curr = dict(sorted_segs[i])
        if float(curr["start"]) < float(prev["end"]):
            mid = (float(curr["start"]) + float(prev["end"])) / 2.0
            prev["end"] = round(mid, 3)
            curr["start"] = round(mid, 3)
        clipped.append(curr)
    return clipped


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
    durations = [d for d in durations if d > 0.0]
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
    short_turn_ratio = sum(1 for d in durations if d < 2.0) / max(len(durations), 1)
    turns_per_min = len(durations) / max(total_span / 60.0, 1e-6)

    return {
        "median_turn_sec": float(statistics.median(durations)),
        "p25_turn_sec": float(p25),
        "short_turn_ratio": float(short_turn_ratio),
        "turns_per_min": float(turns_per_min),
        "avg_turn_sec": float(sum(durations) / len(durations)),
    }


def _should_use_asr_first(turn_profile: Dict[str, float]) -> bool:
    median_turn = float(turn_profile.get("median_turn_sec", 0.0))
    p25_turn = float(turn_profile.get("p25_turn_sec", 0.0))
    short_ratio = float(turn_profile.get("short_turn_ratio", 0.0))
    turns_per_min = float(turn_profile.get("turns_per_min", 0.0))

    return (
        p25_turn < 1.2
        or short_ratio >= 0.45
        or turns_per_min >= 18.0
        or (median_turn < 2.2 and short_ratio >= 0.30)
    )


def _should_use_asr_first_for_backend(
    turn_profile: Dict[str, float],
    backend: str,
    is_telephony: bool = False,
) -> bool:
    if _should_use_asr_first(turn_profile):
        return True

    median_turn = float(turn_profile.get("median_turn_sec", 0.0))
    p25_turn = float(turn_profile.get("p25_turn_sec", 0.0))
    short_ratio = float(turn_profile.get("short_turn_ratio", 0.0))
    turns_per_min = float(turn_profile.get("turns_per_min", 0.0))

    if is_telephony:
        if bool(getattr(config, "ASR_FIRST_FOR_TELEPHONY", True)):
            return (
                p25_turn < 2.2
                or short_ratio >= 0.18
                or turns_per_min >= 6.0
                or (median_turn > 0.0 and median_turn < 4.5)
            )
        return (
            p25_turn < 1.35
            or short_ratio >= 0.35
            or turns_per_min >= 12.0
            or (median_turn < 3.2 and short_ratio >= 0.28)
            or (p25_turn < 1.55 and turns_per_min >= 10.0)
        )

    if backend != "senko":
        return False

    # Для senko asr-first полезен на действительно дробных, частых диалогах.
    # Если сделать пороги слишком мягкими, умеренно-пошаговые звонки начинают
    # схлопываться в длинные ASR-куски и assignment теряет короткие ответы.
    return (
        p25_turn < 0.95
        or short_ratio >= 0.50
        or turns_per_min >= 17.0
        or (median_turn < 2.4 and short_ratio >= 0.33)
        or (p25_turn < 1.15 and turns_per_min >= 15.0)
    )


def _is_already_16k_mono_wav_fast(file_path: str) -> bool:
    """Быстрая проверка WAV-заголовка (дублируется здесь для независимости)."""
    import struct

    try:
        with open(file_path, "rb") as f:
            data = f.read(44)
        if len(data) < 44:
            return False
        if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            return False
        if data[12:16] != b"fmt ":
            return False
        if struct.unpack_from("<H", data, 20)[0] != 1:
            return False
        if struct.unpack_from("<H", data, 22)[0] != 1:
            return False
        if struct.unpack_from("<I", data, 24)[0] != 16000:
            return False
        if struct.unpack_from("<H", data, 34)[0] != 16:
            return False
        return True
    except Exception:
        return False


async def _transcribe_stereo_split(
    audio_path: str,
    transcriber,
    diarizer,
    punctuation_mode: str,
    progress_callback,
    duration_seconds: float,
    preloaded_audio: Optional[AudioSegment] = None,
) -> Dict[str, Any]:
    """Транскрибирует стерео-файл: L канал = спикер 1, R канал = спикер 2."""
    import tempfile
    from pydub import AudioSegment

    if preloaded_audio is not None:
        audio = preloaded_audio
    else:
        audio = AudioSegment.from_file(audio_path)

    if audio.channels < 2:
        raise ValueError("Stereo split requires stereo audio")

    left = audio.split_to_mono()[0]
    right = audio.split_to_mono()[1]

    if _channels_are_identical(left, right):
        logger.info("Stereo split: каналы идентичны, конвертация в моно...")
        mono = left.set_frame_rate(16000).set_channels(1)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            mono.export(f.name, format="wav")
            mono_path = f.name
        try:
            result = await transcriber.transcribe(
                mono_path,
                punctuation_mode=punctuation_mode,
                progress_callback=_make_transcribe_progress_cb(
                    progress_callback, duration_seconds, 35.0, 90.0
                ),
            )
            assigned = []
            for seg in result.get("segments", []):
                text = (seg.get("text") or "").strip()
                if not text:
                    continue
                assigned.append(
                    {
                        "start": round(float(seg["start"]), 3),
                        "end": round(float(seg["end"]), 3),
                        "text": text,
                        "speaker_id": 1,
                        "speaker": "SPEAKER 1",
                    }
                )
            return {
                "transcriptText": result.get("transcriptText", ""),
                "raw_text": result.get("raw_text", ""),
                "textLength": result.get("textLength", 0),
                "processing_time": result.get("processing_time", 0),
                "duration_seconds": duration_seconds,
                "segments": assigned,
            }
        finally:
            try:
                os.remove(mono_path)
            except Exception:
                pass

    logger.info("Stereo split: транскрибация каждого канала отдельно...")
    left = left.set_frame_rate(16000).set_channels(1)
    right = right.set_frame_rate(16000).set_channels(1)

    with (
        tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as lf,
        tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as rf,
    ):
        left.export(lf.name, format="wav")
        right.export(rf.name, format="wav")
        left_path, right_path = lf.name, rf.name

    try:
        if progress_callback:
            await progress_callback(
                35.0, "transcribing", duration_seconds=duration_seconds
            )

        result_l = await transcriber.transcribe(
            left_path,
            punctuation_mode=punctuation_mode,
            progress_callback=None,
        )
        result_r = await transcriber.transcribe(
            right_path,
            punctuation_mode=punctuation_mode,
            progress_callback=None,
        )

        if progress_callback:
            await progress_callback(
                90.0, "saving_result", duration_seconds=duration_seconds
            )

        all_segments = []
        for seg in result_l.get("segments", []):
            text = (seg.get("text") or "").strip()
            if not text:
                continue
            all_segments.append(
                {
                    "start": round(float(seg["start"]), 3),
                    "end": round(float(seg["end"]), 3),
                    "text": text,
                    "speaker_id": 1,
                    "speaker": "SPEAKER 1",
                }
            )
        for seg in result_r.get("segments", []):
            text = (seg.get("text") or "").strip()
            if not text:
                continue
            all_segments.append(
                {
                    "start": round(float(seg["start"]), 3),
                    "end": round(float(seg["end"]), 3),
                    "text": text,
                    "speaker_id": 2,
                    "speaker": "SPEAKER 2",
                }
            )

        all_segments.sort(key=lambda x: x["start"])
        raw_parts = [s["text"] for s in all_segments]
        raw_text = " ".join(raw_parts).strip()
        total_processing = result_l.get("processing_time", 0) + result_r.get(
            "processing_time", 0
        )

        return {
            "transcriptText": raw_text,
            "raw_text": raw_text,
            "textLength": len(raw_text),
            "processing_time": round(total_processing, 2),
            "duration_seconds": duration_seconds,
            "segments": all_segments,
        }
    finally:
        for p in (left_path, right_path):
            try:
                os.remove(p)
            except Exception:
                pass


def _channels_are_identical(
    left: AudioSegment, right: AudioSegment, threshold: float = 0.95
) -> bool:
    """Проверяет, идентичны ли два аудио-канала (корреляция > threshold)."""
    try:
        import numpy as np

        l_samples = np.array(left.get_array_of_samples(), dtype=np.float64)
        r_samples = np.array(right.get_array_of_samples(), dtype=np.float64)
        min_len = min(len(l_samples), len(r_samples))
        if min_len < 1000:
            return True
        l_samples = l_samples[:min_len]
        r_samples = r_samples[:min_len]
        l_norm = l_samples - np.mean(l_samples)
        r_norm = r_samples - np.mean(r_samples)
        denom = np.sqrt(np.sum(l_norm**2) * np.sum(r_norm**2))
        if denom == 0:
            return True
        correlation = np.sum(l_norm * r_norm) / denom
        return correlation > threshold
    except Exception:
        return False


def _normalize_words_for_preservation(text: str) -> List[str]:
    normalized = (text or "").strip().lower().replace("ё", "е")
    normalized = re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized.split() if normalized else []


def _compute_text_preservation(
    raw_text: str,
    assigned_segments: List[Dict[str, Any]],
) -> Dict[str, Any]:
    assigned_text = " ".join(
        (seg.get("text") or "").strip() for seg in assigned_segments if seg.get("text")
    )
    raw_tokens = _normalize_words_for_preservation(raw_text)
    assigned_tokens = _normalize_words_for_preservation(assigned_text)
    return {
        "ok": raw_tokens == assigned_tokens,
        "raw_words": len(raw_tokens),
        "assigned_words": len(assigned_tokens),
        "fallback_applied": False,
    }


def _detect_channel_mode(audio_path: str, stereo_split_enabled: bool) -> str:
    try:
        import numpy as np

        audio = AudioSegment.from_file(audio_path)
    except Exception:
        return "unknown"

    if audio.channels < 2:
        return "mono"
    left = audio.split_to_mono()[0]
    right = audio.split_to_mono()[1]
    if _channels_are_identical(left, right):
        return "stereo_identical"

    # Дополнительный confidence-gate для auto split:
    # только если каналы заметно различаются и есть перекос энергий.
    try:
        l_samples = np.array(left.get_array_of_samples(), dtype=np.float64)
        r_samples = np.array(right.get_array_of_samples(), dtype=np.float64)
        min_len = min(len(l_samples), len(r_samples))
        if min_len < 1000:
            return "stereo"

        l = l_samples[:min_len] - np.mean(l_samples[:min_len])
        r = r_samples[:min_len] - np.mean(r_samples[:min_len])
        denom = np.sqrt(np.sum(l**2) * np.sum(r**2))
        corr = float(np.sum(l * r) / denom) if denom > 0 else 1.0
        l_energy = float(np.mean(l_samples[:min_len] ** 2))
        r_energy = float(np.mean(r_samples[:min_len] ** 2))
        energy_ratio = max(l_energy, r_energy) / max(min(l_energy, r_energy), 1e-9)
    except Exception:
        return "stereo"

    if stereo_split_enabled:
        if corr <= 0.93 and energy_ratio >= 1.20:
            return "stereo_split_candidate"
    return "stereo"


def _make_transcribe_progress_cb(
    progress_callback: Optional[Callable[..., Coroutine[Any, Any, None]]],
    duration_seconds: Optional[float],
    pct_start: float,
    pct_end: float,
):
    """Создаёт callback для giga_am (current_index, total_count) -> прогресс 35-90%."""
    if not progress_callback:
        return None

    async def _cb(current: int, total: int) -> None:
        if total <= 0:
            pct = pct_end
        else:
            pct = pct_start + (pct_end - pct_start) * (current / total)
        kwargs: Dict[str, Any] = {}
        if duration_seconds is not None:
            kwargs["duration_seconds"] = duration_seconds
        await progress_callback(pct, "transcribing", **kwargs)

    return _cb


def _stage_timer():
    """Контекстный менеджер для замера времени стадий."""

    class StageTimer:
        __slots__ = ("name", "start", "elapsed")

        def __init__(self, name: str):
            self.name = name
            self.start = time.perf_counter()
            self.elapsed = 0.0

        def __enter__(self):
            self.start = time.perf_counter()
            return self

        def __exit__(self, *args):
            self.elapsed = time.perf_counter() - self.start
            logger.info(f"Stage '{self.name}': {self.elapsed:.2f}s")

    return StageTimer


async def execute_transcription(
    file_path: Optional[str] = None,
    audio_url: Optional[str] = None,
    punctuation_mode: str = "basic",
    model: Optional[str] = None,
    diarization_enabled: bool = False,
    speaker_mode: str = "fixed_2",
    num_speakers: Optional[int] = None,
    max_speakers: Optional[int] = None,
    progress_callback: Optional[Callable[..., Coroutine[Any, Any, None]]] = None,
) -> Dict[str, Any]:
    """
    Выполнить транскрибацию и вернуть результат.

    Returns dict:
        transcript_text, text_length, processing_time, duration_seconds,
        extended_result (raw_text, normalized_text, speaker_text, segments, variants, diarization)
    """
    model_type = model or config.MODEL_TYPE
    if model_type not in config.ASR_MODELS:
        raise ValueError(f"Недопустимая модель: {model_type}")

    stage_timers: Dict[str, float] = {}

    def tick(name: str):
        stage_timers[name] = time.perf_counter()

    def tock(name: str) -> float:
        elapsed = time.perf_counter() - stage_timers.get(name, time.perf_counter())
        stage_timers[name] = elapsed
        return elapsed

    logger.info(
        f"Начало выполнения транскрипции: модель={model_type}, diarization={diarization_enabled}, "
        f"speaker_mode={speaker_mode}"
    )

    transcriber = await _get_or_load_transcriber(model_type)

    local_file_path = file_path
    temp_file_created = False

    tick("download")
    if audio_url and not file_path:
        local_file_path = await transcriber.download_audio(audio_url)
        temp_file_created = True
    tock("download")

    if not local_file_path:
        raise ValueError("Не указан ни файл, ни URL")

    common_wav_path: Optional[str] = None
    common_wav_created = False
    preloaded_audio: Optional[AudioSegment] = None

    try:
        diarization_enabled = bool(diarization_enabled)
        speaker_mode = (
            speaker_mode if speaker_mode in ("fixed_2", "auto") else "fixed_2"
        )
        num_speakers = (
            num_speakers
            if num_speakers and num_speakers > 0
            else (2 if speaker_mode == "fixed_2" else None)
        )
        max_speakers = (
            max_speakers
            if max_speakers and max_speakers > 0
            else config.DIARIZATION_MAX_SPEAKERS
        )

        diarization_segments: List[Dict[str, Any]] = []
        raw_diarization_segments: List[Dict[str, Any]] = []
        normalized_diarization_segments: List[Dict[str, Any]] = []
        exclusive_segments: List[Dict[str, Any]] = []
        assigned_segments: List[Dict[str, Any]] = []
        diarization_fallback_reason: Optional[str] = None
        diarization_debug: Dict[str, Any] = {}
        turn_profile: Dict[str, float] = {}
        pipeline_mode = "asr_first"
        result: Optional[Dict[str, Any]] = None
        raw_text = ""
        normalized_text = ""
        asr_segments: List[Dict[str, Any]] = []
        duration_seconds: Optional[float] = None
        channel_mode = "mono"
        diarizer: Optional[SpeakerDiarizationService] = None

        if diarization_enabled:
            if progress_callback:
                await progress_callback(5.0, "preparing_audio")
            tick("prepare_wav")
            use_librosa = getattr(config, "DIARIZATION_RESAMPLE", False)
            normalize_peak = getattr(config, "DIARIZATION_NORMALIZE_PEAK", False)
            preprocessing_profile = getattr(config, "PREPROCESSING_PROFILE", "minimal")
            stereo_split_requested = bool(
                getattr(config, "DIARIZATION_STEREO_SPLIT", False)
                or getattr(config, "STEREO_SPLIT_AUTO_DETECT", True)
            )
            channel_mode = _detect_channel_mode(
                local_file_path,
                stereo_split_requested,
            )

            (
                common_wav_path,
                duration_seconds,
                common_wav_created,
            ) = await prepare_common_wav(
                local_file_path,
                normalize_peak=normalize_peak,
                use_librosa=use_librosa,
                preprocessing_profile=preprocessing_profile,
            )
            wav_prepare_time = tock("prepare_wav")
            logger.info(f"Stage 'prepare_wav': {wav_prepare_time:.2f}s")

            try:
                if progress_callback:
                    await progress_callback(
                        5.0, "diarization", duration_seconds=duration_seconds
                    )
                backend = getattr(config, "DIARIZATION_BACKEND", "senko")
                logger.info("Начало диаризации (%s)...", backend)
                tick("diarization")
                diarizer = await _get_or_load_diarizer()

                sem = _get_diarization_semaphore()
                diarization_audio_path = (
                    local_file_path
                    if channel_mode == "stereo_split_candidate"
                    else common_wav_path
                )
                with sem:
                    diarization_segments = diarizer.diarize(
                        diarization_audio_path,
                        speaker_mode=speaker_mode,
                        num_speakers=num_speakers,
                        max_speakers=max_speakers,
                    )
                diarization_time = tock("diarization")
                logger.info(
                    f"Stage 'diarization': {diarization_time:.2f}s, "
                    f"segments={len(diarization_segments)}"
                )
                logger.info(
                    f"Диаризация завершена: {len(diarization_segments)} сегментов"
                )
                raw_diarization_segments = list(diarization_segments)
                diarization_debug = diarizer.get_last_diarization_debug()

                exclusive_segments = diarizer.get_last_exclusive_segments()
                pyannote_audio_diagnostics = diarizer.get_pyannote_audio_diagnostics()
                if exclusive_segments:
                    logger.info(
                        "Exclusive diarization доступна: %d сегментов (используется для ASR reconciliation, timeline=%s)",
                        len(exclusive_segments),
                        pyannote_audio_diagnostics.get("timeline_choice", "unknown"),
                    )
                if progress_callback:
                    await progress_callback(
                        35.0, "transcribing", duration_seconds=duration_seconds
                    )

                # Preload audio once for all ASR paths
                tick("load_audio_for_asr")
                if channel_mode == "stereo_split_candidate":
                    loop = asyncio.get_event_loop()
                    preloaded_audio = await loop.run_in_executor(
                        None,
                        lambda: AudioSegment.from_file(local_file_path),
                    )
                    logger.info(
                        "Audio preloaded for ASR (stereo source preserved for split)"
                    )
                else:
                    already_prepared = _is_already_16k_mono_wav_fast(common_wav_path)
                    if already_prepared:
                        loop = asyncio.get_event_loop()
                        preloaded_audio = await loop.run_in_executor(
                            None, lambda: AudioSegment.from_file(common_wav_path)
                        )
                        logger.info(
                            "Audio preloaded for ASR (WAV already in 16kHz mono 16-bit)"
                        )
                    else:
                        loop = asyncio.get_event_loop()
                        preloaded_audio = await loop.run_in_executor(
                            None, lambda: AudioSegment.from_file(common_wav_path)
                        )
                load_audio_time = tock("load_audio_for_asr")
                logger.info(f"Stage 'load_audio_for_asr': {load_audio_time:.2f}s")

                if diarization_segments:
                    is_mono_audio = bool(
                        preloaded_audio is not None and preloaded_audio.channels <= 1
                    )
                    is_stereo_split = (
                        channel_mode == "stereo_split_candidate"
                        or (
                            _has_overlapping_segments(raw_diarization_segments)
                            and not is_mono_audio
                        )
                    )
                    backend_hints = diarization_debug.get("backend_hints", {})
                    selected_backend = (
                        diarization_debug.get("selected_backend") or backend
                    )
                    audio_profile = diarization_debug.get("audio_profile", {}) or {}
                    is_telephony = preprocessing_profile == "telephony" or bool(
                        audio_profile.get("telephony_like")
                    )
                    effective_preprocessing_profile = (
                        "telephony" if is_telephony else preprocessing_profile
                    )
                    pipeline_turn_profile = backend_hints.get("pipeline_turn_profile")
                    turn_profile = pipeline_turn_profile or _build_turn_profile(
                        raw_diarization_segments
                    )
                    use_asr_then_assign = _should_use_asr_first_for_backend(
                        turn_profile,
                        str(selected_backend),
                        is_telephony=is_telephony,
                    )

                    normalized_diarization_segments = (
                        diarizer.normalize_segments_for_transcript(diarization_segments)
                    )
                    if normalized_diarization_segments:
                        diarization_segments = normalized_diarization_segments

                    single_long = (
                        len(diarization_segments) == 1
                        and (
                            float(diarization_segments[0].get("end", 0))
                            - float(diarization_segments[0].get("start", 0))
                        )
                        > 60.0
                    )
                    if use_asr_then_assign:
                        logger.info(
                            "ASR-first + boundary-aware assignment: median=%.2fs, p25=%.2fs, short_ratio=%.2f, turns/min=%.1f",
                            turn_profile.get("median_turn_sec", 0.0),
                            turn_profile.get("p25_turn_sec", 0.0),
                            turn_profile.get("short_turn_ratio", 0.0),
                            turn_profile.get("turns_per_min", 0.0),
                        )
                    if is_stereo_split:
                        pipeline_mode = "asr_first"
                        channel_mode = "stereo_split"
                        tick("asr")
                        logger.info(
                            "Stereo split: транскрибация каждого канала отдельно..."
                        )
                        try:
                            result = await _transcribe_stereo_split(
                                local_file_path,
                                transcriber,
                                diarizer,
                                punctuation_mode,
                                progress_callback,
                                duration_seconds,
                                preloaded_audio=preloaded_audio,
                            )
                            asr_time = tock("asr")
                            logger.info(f"Stage 'asr': {asr_time:.2f}s")
                            raw_text = result.get("raw_text", "")
                            normalized_text = result.get("transcriptText", "")
                            asr_segments = result.get("segments", [])
                            assigned_segments = asr_segments
                            output_variants = diarizer.build_output_variants(
                                assigned_segments=assigned_segments,
                                raw_text=raw_text,
                                normalized_text=normalized_text,
                            )
                        except Exception as stereo_err:
                            tock("asr_stereo_failed")
                            logger.warn(
                                "Stereo split не удался (%s), fallback на segment-by-segment с диаризацией",
                                stereo_err,
                            )
                            diarization_segments = _clip_overlapping_segments(
                                raw_diarization_segments
                            )
                            pipeline_mode = "diarization_first"
                            result = await transcriber.transcribe_by_time_segments(
                                common_wav_path,
                                diarization_segments,
                                punctuation_mode=punctuation_mode,
                                progress_callback=_make_transcribe_progress_cb(
                                    progress_callback, duration_seconds, 35.0, 90.0
                                ),
                                preloaded_audio=None,
                                segmentation_hints={
                                    "turn_profile": turn_profile,
                                    "preprocessing_profile": effective_preprocessing_profile,
                                },
                            )
                            asr_time = tock("asr")
                            logger.info(f"Stage 'asr': {asr_time:.2f}s")
                            raw_text = result.get("raw_text", "")
                            normalized_text = result.get("transcriptText", "")
                            asr_segments = result.get("segments", [])
                            assigned_segments = diarizer.assign_speakers_to_asr_segments(
                                asr_segments, diarization_segments
                            )
                            output_variants = diarizer.build_output_variants(
                                assigned_segments=assigned_segments,
                                raw_text=raw_text,
                                normalized_text=normalized_text,
                            )
                    elif single_long or use_asr_then_assign:
                        pipeline_mode = "asr_first"
                        tick("asr")
                        result = await transcriber.transcribe(
                            common_wav_path,
                            punctuation_mode=punctuation_mode,
                            progress_callback=_make_transcribe_progress_cb(
                                progress_callback, duration_seconds, 35.0, 90.0
                            ),
                            preloaded_audio=preloaded_audio,
                            segmentation_hints={
                                "turn_profile": turn_profile,
                                "preprocessing_profile": effective_preprocessing_profile,
                            },
                        )
                        asr_time = tock("asr")
                        logger.info(f"Stage 'asr': {asr_time:.2f}s")
                        raw_text = result.get("raw_text", "")
                        normalized_text = result.get("transcriptText", "")
                        asr_segments = result.get("segments", [])
                        assignment_diarization = (
                            exclusive_segments
                            or normalized_diarization_segments
                            or raw_diarization_segments
                        )
                        assigned_segments = diarizer.assign_speakers_to_asr_segments(
                            asr_segments,
                            assignment_diarization,
                            split_boundaries=True,
                        )
                        output_variants = diarizer.build_output_variants(
                            assigned_segments=assigned_segments,
                            raw_text=raw_text,
                            normalized_text=normalized_text,
                        )
                    else:
                        pipeline_mode = "diarization_first"
                        asr_min_turn_ms = int(
                            getattr(
                                config,
                                "DIARIZATION_WORKER_MIN_TURN_MS",
                                300,
                            )
                        )
                        asr_merge_gap_ms = int(
                            getattr(
                                config,
                                "DIARIZATION_WORKER_MERGE_GAP_MS",
                                400,
                            )
                        )
                        if not is_telephony:
                            asr_min_turn_ms = max(asr_min_turn_ms, 900)
                            asr_merge_gap_ms = max(asr_merge_gap_ms, 500)
                        diarization_segments_for_asr = (
                            diarizer.normalize_segments_for_transcript(
                                raw_diarization_segments,
                                min_turn_ms=asr_min_turn_ms,
                                merge_gap_ms=asr_merge_gap_ms,
                            )
                            or (
                                normalized_diarization_segments
                                or raw_diarization_segments
                            )
                        )
                        tick("asr")
                        result = await transcriber.transcribe_by_time_segments(
                            common_wav_path,
                            diarization_segments_for_asr,
                            punctuation_mode=punctuation_mode,
                            progress_callback=_make_transcribe_progress_cb(
                                progress_callback, duration_seconds, 35.0, 90.0
                            ),
                            preloaded_audio=preloaded_audio,
                            segmentation_hints={
                                "turn_profile": turn_profile,
                                "preprocessing_profile": effective_preprocessing_profile,
                            },
                        )
                        asr_time = tock("asr")
                        logger.info(f"Stage 'asr': {asr_time:.2f}s")
                        raw_text = result.get("raw_text", "")
                        normalized_text = result.get("transcriptText", "")
                        asr_segments = result.get("segments", [])
                        assignment_diarization = (
                            exclusive_segments
                            or normalized_diarization_segments
                            or raw_diarization_segments
                        )
                        assigned_segments = diarizer.assign_speakers_to_asr_segments(
                            asr_segments,
                            assignment_diarization,
                            split_boundaries=True,
                        )
                        output_variants = diarizer.build_output_variants(
                            assigned_segments=assigned_segments,
                            raw_text=raw_text,
                            normalized_text=normalized_text,
                        )
                else:
                    tick("asr")
                    result = await transcriber.transcribe(
                        common_wav_path,
                        punctuation_mode=punctuation_mode,
                        progress_callback=_make_transcribe_progress_cb(
                            progress_callback, duration_seconds, 35.0, 90.0
                        ),
                        preloaded_audio=preloaded_audio,
                    )
                    asr_time = tock("asr")
                    logger.info(f"Stage 'asr': {asr_time:.2f}s")
                    raw_text = result.get("raw_text", "")
                    normalized_text = result.get("transcriptText", "")
                    asr_segments = result.get("segments", [])
                    output_variants = (
                        SpeakerDiarizationService.build_output_variants_fallback(
                            asr_segments,
                            raw_text,
                            normalized_text,
                        )
                    )
            except Exception as diarization_error:
                diarization_time = tock("diarization")
                logger.warn(
                    "Stage 'diarization' failed after %.2fs: %s",
                    diarization_time,
                    diarization_error,
                )
                diarization_fallback_reason = f"ошибка диаризации={diarization_error!s}"
                logger.warn(f"Diarization fallback: {diarization_fallback_reason}")
                pipeline_mode = "asr_first"
                tick("asr_fallback")
                result = await transcriber.transcribe(
                    common_wav_path,
                    punctuation_mode=punctuation_mode,
                    progress_callback=_make_transcribe_progress_cb(
                        progress_callback, duration_seconds, 35.0, 90.0
                    ),
                    preloaded_audio=preloaded_audio,
                )
                asr_time = tock("asr_fallback")
                logger.info(f"Stage 'asr_fallback': {asr_time:.2f}s")
                raw_text = result.get("raw_text", "")
                normalized_text = result.get("transcriptText", "")
                asr_segments = result.get("segments", [])
                output_variants = (
                    SpeakerDiarizationService.build_output_variants_fallback(
                        asr_segments,
                        raw_text,
                        normalized_text,
                    )
                )
        else:
            if progress_callback:
                await progress_callback(5.0, "loading_audio")
            tick("load_audio")
            loop = asyncio.get_event_loop()
            try:
                audio_seg = await loop.run_in_executor(
                    None, lambda: AudioSegment.from_file(local_file_path)
                )
                duration_seconds = round(len(audio_seg) / 1000.0, 2)
            except Exception as e:
                logger.warn(f"Не удалось получить длительность аудио: {e}")
            load_audio_time = tock("load_audio")
            logger.info(f"Stage 'load_audio': {load_audio_time:.2f}s")

            if progress_callback:
                await progress_callback(
                    35.0, "transcribing", duration_seconds=duration_seconds
                )
            logger.info("Начало транскрипции (без диаризации)...")
            tick("asr")
            result = await transcriber.transcribe(
                local_file_path,
                punctuation_mode=punctuation_mode,
                progress_callback=_make_transcribe_progress_cb(
                    progress_callback, duration_seconds, 35.0, 90.0
                ),
            )
            asr_time = tock("asr")
            logger.info(f"Stage 'asr': {asr_time:.2f}s")
            raw_text = result.get("raw_text", "")
            normalized_text = result.get("transcriptText", "")
            asr_segments = result.get("segments", [])
            output_variants = SpeakerDiarizationService.build_output_variants_fallback(
                asr_segments,
                raw_text,
                normalized_text,
            )

        tick("result_build")
        role_labeler = SpeakerRoleLabeler(config)
        if assigned_segments:
            assigned_segments = role_labeler.refine_assigned_segments(assigned_segments)

        preservation_segments = assigned_segments or output_variants.get("segments", [])
        text_preservation = _compute_text_preservation(raw_text, preservation_segments)
        guard_enabled = bool(getattr(config, "TEXT_PRESERVATION_GUARD", True))
        if guard_enabled and not text_preservation.get("ok") and asr_segments:
            logger.warn(
                "Text preservation mismatch: raw_words=%s assigned_words=%s; fallback to unsplit assignment",
                text_preservation.get("raw_words"),
                text_preservation.get("assigned_words"),
            )
            if diarization_enabled and diarizer is not None and raw_diarization_segments:
                fallback_assigned = diarizer.assign_speakers_to_asr_segments(
                    asr_segments,
                    raw_diarization_segments,
                    split_boundaries=False,
                )
            else:
                fallback_assigned = []

            if fallback_assigned:
                assigned_segments = role_labeler.refine_assigned_segments(fallback_assigned)
                text_preservation = _compute_text_preservation(raw_text, assigned_segments)
                text_preservation["fallback_applied"] = True

        if assigned_segments:
            output_variants = diarizer.build_output_variants(
                assigned_segments=assigned_segments,
                raw_text=raw_text,
                normalized_text=normalized_text,
            )

        configured_backend = getattr(config, "DIARIZATION_BACKEND", "senko")
        selected_backend = diarization_debug.get("selected_backend")
        candidate_scores = diarization_debug.get("candidate_scores", [])
        diarization_profile = getattr(config, "DIARIZATION_PROFILE", "auto")
        preprocessing_profile = getattr(config, "PREPROCESSING_PROFILE", "minimal")
        role_labeling_mode = getattr(config, "ROLE_LABELING_MODE", "none")
        pyannote_audio_diagnostics = (
            diarizer.get_pyannote_audio_diagnostics()
            if diarization_enabled and diarizer is not None
            else {}
        )

        # Voiceprint-based role hints (опционально, gated VOICEPRINT_ENABLED).
        # Если включено и для компании этого звонка зарегистрированы voiceprint'ы,
        # роль operator/client определяется акустически и перекрывает лексику.
        # Default off — никакой регрессии для компаний без voiceprint'ов.
        voiceprint_role_hints: Optional[Dict[int, str]] = None
        if (
            bool(getattr(config, "VOICEPRINT_ENABLED", False))
            and assigned_segments
            and (raw_diarization_segments or assignment_diarization)
        ):
            try:
                from services.voiceprint_service import VoiceprintService

                company_id = VoiceprintService.extract_company_id(
                    audio_url or local_file_path or file_path
                )
                if company_id:
                    vp_svc = VoiceprintService(config, logger)
                    matches = vp_svc.match_diarization(
                        audio_path=common_wav_path or local_file_path,
                        diarization_segments=(
                            raw_diarization_segments or assignment_diarization
                        ),
                        company_id=company_id,
                    )
                    if matches:
                        voiceprint_role_hints = VoiceprintService.to_role_hints(matches)
                        if voiceprint_role_hints:
                            logger.info(
                                "Voiceprint hints (company=%s): %s (raw matches=%s)",
                                company_id, voiceprint_role_hints, matches,
                            )
            except Exception as vp_err:  # never block pipeline on voiceprint
                logger.warn("VoiceprintService failed (non-fatal): %s", vp_err)

        role_results = role_labeler.label_roles(
            assigned_segments, diarization_debug,
            voiceprint_role_hints=voiceprint_role_hints,
        )
        asr_vad_diagnostics = dict((result or {}).get("vad_diagnostics") or {})
        extended_result = {
            "raw_text": raw_text,
            "normalized_text": normalized_text,
            "speaker_text": output_variants.get("speaker_text", ""),
            "speaker_text_with_timestamps": output_variants.get(
                "speaker_text_with_timestamps", ""
            ),
            "segments": output_variants.get("segments", []),
            "merged_segments": output_variants.get("merged_segments", []),
            "variants": output_variants.get("variants", {}),
            "diarization": {
                "enabled": diarization_enabled,
                "backend": configured_backend if diarization_enabled else None,
                "selected_backend": selected_backend if diarization_enabled else None,
                "pipeline": pipeline_mode
                if diarization_enabled and not diarization_fallback_reason
                else "asr_first",
                "mode": speaker_mode,
                "num_speakers": num_speakers,
                "max_speakers": max_speakers,
                "diarization_segments_count": len(
                    raw_diarization_segments or diarization_segments
                ),
                "assigned_segments_count": len(assigned_segments),
                "turn_profile": turn_profile,
                "candidate_scores": candidate_scores,
                "audio_profile": diarization_debug.get("audio_profile", {}),
                "runtime_profile": diarization_debug.get("runtime_profile", {}),
                "channel_mode": channel_mode,
                "vad": asr_vad_diagnostics,
                "fallback_reason": diarization_fallback_reason,
                "profile": diarization_profile if diarization_enabled else None,
                "preprocessing_profile": preprocessing_profile,
                "text_preservation": text_preservation,
                "exclusive_diarization_used": bool(exclusive_segments)
                if diarization_enabled
                else False,
                "exclusive_segments_count": len(exclusive_segments)
                if diarization_enabled and exclusive_segments
                else 0,
                "pyannote_audio_diagnostics": pyannote_audio_diagnostics
                if diarization_enabled
                else {},
            },
            "role_labeling": {
                "mode": role_labeling_mode,
                "roles": role_results,
            },
        }

        import sys

        result_size = sys.getsizeof(str(extended_result))
        logger.info(
            f"Транскрипция завершена: size={result_size / 1024:.1f}KB, segments={len(output_variants.get('segments', []))}, "
            f"text_len={len(normalized_text)}, duration={duration_seconds}s"
        )

        result_build_time = tock("result_build")
        extended_result["stage_timing"] = {
            k: round(v, 3) for k, v in stage_timers.items()
        }

        if progress_callback:
            await progress_callback(
                95.0, "saving_result", duration_seconds=duration_seconds
            )

        logger.info(f"Stage 'result_build': {result_build_time:.3f}s")
        total_time = sum(v for k, v in stage_timers.items() if k not in ("download",))
        logger.info(
            f"Stage timing summary: { {k: f'{v:.2f}s' for k, v in stage_timers.items()} }"
        )

        return {
            "transcript_text": normalized_text,
            "text_length": (result or {}).get("textLength", 0),
            "processing_time": (result or {}).get("processing_time", 0.0),
            "duration_seconds": (result or {}).get("duration_seconds"),
            "extended_result": extended_result,
        }
    finally:
        if common_wav_created and common_wav_path and os.path.exists(common_wav_path):
            try:
                os.remove(common_wav_path)
            except Exception:
                pass
        if temp_file_created and local_file_path and os.path.exists(local_file_path):
            try:
                os.remove(local_file_path)
            except Exception:
                pass
