import os
import tempfile
import asyncio
from pydub import AudioSegment
from typing import Optional, Tuple
from logger import NestLogger
from config.config import Config

logger = NestLogger(
    name="AudioUtils",
    level=Config().LOG_LEVEL,
    context="AudioUtils"
)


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

