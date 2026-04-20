"""
Исполнитель транскрибации.

Не зависит от WS или API. Принимает параметры задачи, возвращает результат.
"""

from __future__ import annotations

import asyncio
import os
import platform
import threading
from typing import Any, Callable, Coroutine, Dict, Optional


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
from services.speaker_diarization import SpeakerDiarizationService
from services.audio_utils import prepare_common_wav
from pydub import AudioSegment

config = Config()
logger = NestLogger(name="TaskExecutor", level=config.LOG_LEVEL, context="TaskExecutor")

_transcribers: Dict[str, AudioTranscriberGigaAM] = {}
_transcribers_lock = threading.Lock()
_speaker_diarizer: Optional[SpeakerDiarizationService] = None
_speaker_diarizer_lock = threading.Lock()
_diarization_semaphore: Optional[threading.Semaphore] = None
_diarization_semaphore_lock = threading.Lock()


def _get_diarization_semaphore() -> threading.Semaphore:
    """Returns a semaphore limiting concurrent diarization calls on CPU."""
    global _diarization_semaphore
    with _diarization_semaphore_lock:
        if _diarization_semaphore is None:
            max_par = getattr(config, "DIARIZATION_MAX_PARALLEL", 1)
            if max_par <= 0:
                max_par = 1
            _diarization_semaphore = threading.Semaphore(max_par)
            logger.info(f"Diarization semaphore initialised: max_parallel={max_par}")
        return _diarization_semaphore


def init_torch():
    """Настроить torch threads (вызвать один раз при старте процесса).

    При параллельных задачах (CONCURRENT_TASKS > 1) ограничиваем потоки на таск,
    чтобы избежать oversubscription: 4 задачи × все ядра = deadlock.
    """
    if not torch.cuda.is_available():
        n_cpu = os.cpu_count() or 4
        concurrent = max(1, int(config.CONCURRENT_TASKS))
        max_threads = max(1, n_cpu // concurrent)
        if config.TORCH_NUM_THREADS > 0:
            cpu_threads = config.TORCH_NUM_THREADS
            if cpu_threads > max_threads:
                logger.warn(
                    f"TORCH_NUM_THREADS={cpu_threads} слишком много для {concurrent} "
                    f"параллельных задач (лимит: {max_threads}), уменьшено"
                )
                cpu_threads = max_threads
        else:
            cpu_threads = max_threads
        torch.set_num_threads(cpu_threads)
        if (
            hasattr(torch, "set_num_interop_threads")
            and config.TORCH_NUM_INTEROP_THREADS is not None
        ):
            torch.set_num_interop_threads(config.TORCH_NUM_INTEROP_THREADS)
        logger.info(
            f"PyTorch CPU threads: {cpu_threads}/task (cpu_count={n_cpu}, "
            f"concurrent_tasks={concurrent}, "
            f"total_capacity={cpu_threads * concurrent})"
        )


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
    global _speaker_diarizer
    if _speaker_diarizer is not None:
        return _speaker_diarizer
    sem = _get_diarization_semaphore()

    def _create():
        with sem:
            return SpeakerDiarizationService(config)

    with _speaker_diarizer_lock:
        if _speaker_diarizer is not None:
            return _speaker_diarizer
        _speaker_diarizer = await asyncio.get_event_loop().run_in_executor(
            None, _create
        )
    logger.info("Сервис диаризации senko загружен")
    return _speaker_diarizer


async def preload_models():
    """Предзагрузить модели при старте: MODEL_TYPE (дефолтная) + PRELOAD_MODELS + senko diarizer.
    Загружается ДО приёма задач, чтобы избежать race condition и параллельной загрузки.
    """
    to_load = list(Config.parse_preload_models())
    default = config.MODEL_TYPE
    if default not in to_load and default in config.ASR_MODELS:
        to_load.insert(0, default)
    # Добавляем v3_e2e_rnnt если это не дефолтная модель — она часто используется
    if "v3_e2e_rnnt" not in to_load and "v3_e2e_rnnt" in config.ASR_MODELS:
        to_load.append("v3_e2e_rnnt")
    for m in to_load:
        if m in config.ASR_MODELS:
            await _get_or_load_transcriber(m)
        else:
            logger.warn(f"Модель {m} не в ASR_MODELS, пропуск")
    # Предзагружаем senko diarizer один раз до приёма задач
    if getattr(config, "DIARIZATION_ENABLED", True):
        await _get_or_load_diarizer()
        logger.info("Senko diarizer предзагружен при старте")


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


async def _transcribe_stereo_split(
    audio_path: str,
    transcriber,
    diarizer,
    punctuation_mode: str,
    progress_callback,
    duration_seconds: float,
) -> Dict[str, Any]:
    """Транскрибирует стерео-файл: L канал = спикер 1, R канал = спикер 2.
    Если каналы идентичны (корреляция > 0.95) — конвертирует в моно и транскрибирует один раз.
    """
    import tempfile
    from pydub import AudioSegment

    audio = AudioSegment.from_file(audio_path)
    if audio.channels < 2:
        raise ValueError("Stereo split requires stereo audio")

    # Проверяем, идентичны ли каналы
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
            # Назначаем всех SPEAKER 1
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

    # Каналы разные — транскрибируем каждый отдельно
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

    logger.info(
        f"Начало выполнения транскрипции: модель={model_type}, diarization={diarization_enabled}, "
        f"speaker_mode={speaker_mode}"
    )

    transcriber = await _get_or_load_transcriber(model_type)

    local_file_path = file_path
    temp_file_created = False

    if audio_url and not file_path:
        local_file_path = await transcriber.download_audio(audio_url)
        temp_file_created = True

    if not local_file_path:
        raise ValueError("Не указан ни файл, ни URL")

    common_wav_path: Optional[str] = None
    common_wav_created = False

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

        diarization_segments = []
        assigned_segments = []
        diarization_fallback_reason: Optional[str] = None
        result = None
        raw_text = ""
        normalized_text = ""
        asr_segments = []

        duration_seconds: Optional[float] = None

        if diarization_enabled:
            if progress_callback:
                await progress_callback(5.0, "preparing_audio")
            use_librosa = getattr(config, "DIARIZATION_RESAMPLE", False)
            normalize_peak = getattr(config, "DIARIZATION_NORMALIZE_PEAK", False)

            (
                common_wav_path,
                duration_seconds,
                common_wav_created,
            ) = await prepare_common_wav(
                local_file_path,
                normalize_peak=normalize_peak,
                use_librosa=use_librosa,
            )

            try:
                if progress_callback:
                    await progress_callback(
                        5.0, "diarization", duration_seconds=duration_seconds
                    )
                logger.info("Начало диаризации (senko)...")
                diarizer = await _get_or_load_diarizer()

                diarization_segments = diarizer.diarize(
                    common_wav_path,
                    speaker_mode=speaker_mode,
                    num_speakers=num_speakers,
                    max_speakers=max_speakers,
                )
                logger.info(
                    f"Диаризация завершена: {len(diarization_segments)} сегментов"
                )
                if progress_callback:
                    await progress_callback(
                        35.0, "transcribing", duration_seconds=duration_seconds
                    )
                if diarization_segments:
                    single_long = (
                        len(diarization_segments) == 1
                        and (
                            float(diarization_segments[0].get("end", 0))
                            - float(diarization_segments[0].get("start", 0))
                        )
                        > 60.0
                    )
                    is_stereo_split = _has_overlapping_segments(diarization_segments)
                    if single_long:
                        result = await transcriber.transcribe(
                            common_wav_path,
                            punctuation_mode=punctuation_mode,
                            progress_callback=_make_transcribe_progress_cb(
                                progress_callback, duration_seconds, 35.0, 90.0
                            ),
                        )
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
                    elif is_stereo_split:
                        logger.info(
                            "Stereo split: транскрибация каждого канала отдельно..."
                        )
                        result = await _transcribe_stereo_split(
                            common_wav_path,
                            transcriber,
                            diarizer,
                            punctuation_mode,
                            progress_callback,
                            duration_seconds,
                        )
                        raw_text = result.get("raw_text", "")
                        normalized_text = result.get("transcriptText", "")
                        asr_segments = result.get("segments", [])
                        assigned_segments = asr_segments
                        output_variants = diarizer.build_output_variants(
                            assigned_segments=assigned_segments,
                            raw_text=raw_text,
                            normalized_text=normalized_text,
                        )
                    else:
                        result = await transcriber.transcribe_by_time_segments(
                            common_wav_path,
                            diarization_segments,
                            punctuation_mode=punctuation_mode,
                            progress_callback=_make_transcribe_progress_cb(
                                progress_callback, duration_seconds, 35.0, 90.0
                            ),
                        )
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
                else:
                    result = await transcriber.transcribe(
                        common_wav_path,
                        punctuation_mode=punctuation_mode,
                        progress_callback=_make_transcribe_progress_cb(
                            progress_callback, duration_seconds, 35.0, 90.0
                        ),
                    )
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
                diarization_fallback_reason = f"senko error={diarization_error!s}"
                logger.warn(f"Diarization fallback: {diarization_fallback_reason}")
                result = await transcriber.transcribe(
                    common_wav_path,
                    punctuation_mode=punctuation_mode,
                    progress_callback=_make_transcribe_progress_cb(
                        progress_callback, duration_seconds, 35.0, 90.0
                    ),
                )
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
            loop = asyncio.get_event_loop()
            try:
                audio_seg = await loop.run_in_executor(
                    None, lambda: AudioSegment.from_file(local_file_path)
                )
                duration_seconds = round(len(audio_seg) / 1000.0, 2)
            except Exception as e:
                logger.warn(f"Не удалось получить длительность аудио: {e}")
            if progress_callback:
                await progress_callback(
                    35.0, "transcribing", duration_seconds=duration_seconds
                )
            logger.info("Начало транскрипции (без диаризации)...")
            result = await transcriber.transcribe(
                local_file_path,
                punctuation_mode=punctuation_mode,
                progress_callback=_make_transcribe_progress_cb(
                    progress_callback, duration_seconds, 35.0, 90.0
                ),
            )
            raw_text = result.get("raw_text", "")
            normalized_text = result.get("transcriptText", "")
            asr_segments = result.get("segments", [])
            output_variants = SpeakerDiarizationService.build_output_variants_fallback(
                asr_segments,
                raw_text,
                normalized_text,
            )

        extended_result = {
            "raw_text": raw_text,
            "normalized_text": normalized_text,
            "speaker_text": output_variants.get("speaker_text", ""),
            "speaker_text_with_timestamps": output_variants.get(
                "speaker_text_with_timestamps", ""
            ),
            "segments": output_variants.get("segments", []),
            "variants": output_variants.get("variants", {}),
            "diarization": {
                "enabled": diarization_enabled,
                "backend": "senko" if diarization_enabled else None,
                "pipeline": "diarization_first"
                if diarization_enabled and not diarization_fallback_reason
                else "asr_first",
                "mode": speaker_mode,
                "num_speakers": num_speakers,
                "max_speakers": max_speakers,
                "diarization_segments_count": len(diarization_segments),
                "assigned_segments_count": len(assigned_segments),
                "fallback_reason": diarization_fallback_reason,
            },
        }

        import sys

        result_size = sys.getsizeof(str(extended_result))
        logger.info(
            f"Транскрипция завершена: size={result_size / 1024:.1f}KB, segments={len(output_variants.get('segments', []))}, "
            f"text_len={len(normalized_text)}, duration={duration_seconds}s"
        )

        if progress_callback:
            await progress_callback(
                95.0, "saving_result", duration_seconds=duration_seconds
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
