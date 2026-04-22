import os
import struct
import tempfile
import asyncio
from pydub import AudioSegment
from typing import Optional, Tuple
from logger import NestLogger
from config.config import Config

logger = NestLogger(name="AudioUtils", level=Config().LOG_LEVEL, context="AudioUtils")


def _is_already_16k_mono_wav_fast(file_path: str) -> bool:
    """Быстрая проверка WAV-заголовка без загрузки всего аудио.

    Проверяет, что файл — стандартный PCM WAV: 16 kHz, моно, 16-bit.
    """
    try:
        with open(file_path, "rb") as f:
            data = f.read(44)
        if len(data) < 44:
            return False
        if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            return False
        if data[12:16] != b"fmt ":
            return False
        audio_fmt = struct.unpack_from("<H", data, 20)[0]
        if audio_fmt != 1:
            return False
        channels = struct.unpack_from("<H", data, 22)[0]
        if channels != 1:
            return False
        sample_rate = struct.unpack_from("<I", data, 24)[0]
        if sample_rate != 16000:
            return False
        bits_per_sample = struct.unpack_from("<H", data, 34)[0]
        if bits_per_sample != 16:
            return False
        return True
    except Exception:
        return False


def _wav_duration_from_header(file_path: str) -> Optional[float]:
    """Определяет длительность WAV-файла из заголовка без полной загрузки.

    Работает для стандартных PCM WAV. Возвращает секунды или None.
    """
    try:
        with open(file_path, "rb") as f:
            riff = f.read(12)
            if len(riff) < 12 or riff[:4] != b"RIFF" or riff[8:12] != b"WAVE":
                return None
            while True:
                chunk_header = f.read(8)
                if len(chunk_header) < 8:
                    return None
                chunk_id = chunk_header[:4]
                chunk_size = struct.unpack("<I", chunk_header[4:8])[0]
                if chunk_id == b"data":
                    byte_rate = 16000 * 2 * 1
                    return chunk_size / byte_rate
                f.seek(chunk_size, 1)
    except Exception:
        return None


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
    """Полная проверка через AudioSegment (медленнее, надёжнее)."""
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
    import hashlib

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
    preprocessing_profile: str = "minimal",
) -> Tuple[str, float, bool]:
    """
    Подготавливает единый WAV (16kHz mono 16-bit) для диаризации и ASR.

    Если входной файл уже в нужном формате — возвращает его без конвертации.
    Иначе создаёт временный WAV через pydub или librosa.

    Returns (wav_path, duration_seconds, created_temp).
    created_temp is True if a new temp WAV was created (caller must clean up).
    """
    loop = asyncio.get_event_loop()

    if _is_already_16k_mono_wav_fast(audio_path):
        duration = _wav_duration_from_header(audio_path)
        if duration is None:
            audio = await loop.run_in_executor(
                None, lambda: AudioSegment.from_file(audio_path)
            )
            duration = len(audio) / 1000.0
        logger.info(
            f"AudioUtils: fast-path — аудио уже 16kHz mono 16-bit, "
            f"duration={duration:.2f}s"
        )
        return audio_path, duration, False

    tmp_path = tempfile.mktemp(suffix=".wav")

    def _convert():
        if use_librosa:
            from services.speaker_diarization import _prepare_wav_mono_librosa

            _prepare_wav_mono_librosa(
                audio_path,
                tmp_path,
                normalize_peak,
                preprocessing_profile=preprocessing_profile,
            )
        else:
            from services.speaker_diarization import _prepare_wav_mono_pydub

            _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)

    await loop.run_in_executor(None, _convert)

    duration = _wav_duration_from_header(tmp_path)
    if duration is None:
        audio = await loop.run_in_executor(
            None, lambda: AudioSegment.from_file(tmp_path)
        )
        duration = len(audio) / 1000.0
    logger.info(
        f"AudioUtils: подготовлен общий WAV ({tmp_path[-20:]}), "
        f"duration={duration:.2f}s, librosa={use_librosa}, "
        f"normalize_peak={normalize_peak}, profile={preprocessing_profile}"
    )
    return tmp_path, duration, True
