import os
import tempfile
import asyncio
import hashlib
from pydub import AudioSegment
from typing import Optional, Tuple
from logger import NestLogger
from config.config import Config

logger = NestLogger(name="AudioUtils", level=Config().LOG_LEVEL, context="AudioUtils")


async def get_audio_duration(file_path: str) -> float:
    """Получение длительности аудиофайла в секундах"""
    try:
        loop = asyncio.get_event_loop()
        audio = await loop.run_in_executor(None, AudioSegment.from_file, file_path)
        duration_ms = len(audio)
        duration_seconds = duration_ms / 1000.0
        return duration_seconds
    except Exception as e:
        logger.error(f"Ошибка определения длительности аудио: {e}")
        raise


async def get_audio_file_size(file_path: str) -> float:
    """Получение размера файла в MB"""
    try:
        size_bytes = os.path.getsize(file_path)
        size_mb = size_bytes / (1024 * 1024)
        return size_mb
    except Exception as e:
        logger.error(f"Ошибка определения размера файла: {e}")
        raise


def _is_already_16k_mono_wav(file_path: str) -> bool:
    """Fast-path check: returns True if file is already 16kHz mono 16-bit WAV."""
    try:
        audio = AudioSegment.from_file(file_path)
        return (
            audio.frame_rate == 16000
            and audio.channels == 1
            and audio.sample_width == 2
        )
    except Exception:
        return False


def _get_audio_hash(file_path: str) -> str:
    """MD5 hash of first 64KB + file size — fast cache key for processed audio."""
    h = hashlib.md5()
    with open(file_path, "rb") as f:
        h.update(f.read(65536))
    stat = os.stat(file_path)
    h.update(str(stat.st_size).encode())
    return h.hexdigest()


async def prepare_common_wav(
    audio_path: str,
    normalize_peak: bool = False,
    use_librosa: bool = False,
) -> Tuple[str, float, bool]:
    """
    Prepare a single common WAV (16kHz mono 16-bit) for both diarization and ASR.
    Reuses conversion when called multiple times with the same audio.

    Returns (wav_path, duration_seconds, created_temp).
    created_temp is True if a new temp WAV was created (caller must clean up).
    Raises if conversion fails.
    """
    loop = asyncio.get_event_loop()

    if _is_already_16k_mono_wav(audio_path):
        audio = await loop.run_in_executor(
            None, lambda: AudioSegment.from_file(audio_path)
        )
        duration = len(audio) / 1000.0
        logger.info(
            f"AudioUtils: fast-path — audio already 16kHz mono 16-bit, "
            f"duration={duration:.2f}s"
        )
        return audio_path, duration, False

    tmp_path = tempfile.mktemp(suffix=".wav")

    def _convert():
        if use_librosa:
            from services.speaker_diarization import _prepare_wav_mono_librosa

            _prepare_wav_mono_librosa(audio_path, tmp_path, normalize_peak)
        else:
            from services.speaker_diarization import _prepare_wav_mono_pydub

            _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)

    await loop.run_in_executor(None, _convert)

    audio = await loop.run_in_executor(None, lambda: AudioSegment.from_file(tmp_path))
    duration = len(audio) / 1000.0
    logger.info(
        f"AudioUtils: prepared common WAV ({tmp_path[-20:]}), "
        f"duration={duration:.2f}s, librosa={use_librosa}, "
        f"normalize_peak={normalize_peak}"
    )
    return tmp_path, duration, True
