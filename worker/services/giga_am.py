import asyncio
import os
import re
import tempfile
import threading
import time
import warnings
from contextlib import contextmanager
from typing import Awaitable, Callable, List, Optional, Tuple
from logger import NestLogger
import aiohttp
import gigaam
import torch
from pydub import AudioSegment
from silero_vad import load_silero_vad, get_speech_timestamps
import gc
from services.punctuation_restorer import PunctuationRestorer
from services.asr_lexicon_normalizer import AsrLexiconNormalizer


class AudioTranscriberGigaAM:
    def __init__(self, config, model_type: str):
        self._configure_warnings()
        self.config = config
        self.model_type = model_type
        self.is_e2e = "e2e" in model_type
        self.logger = NestLogger(
            name="GigaAMTranscriber", level=config.LOG_LEVEL, context="AudioTranscriber"
        )
        # Загрузка модели с подавлением предупреждений
        with self._suppress_torch_warnings():
            self.model = gigaam.load_model(
                model_type,
                fp16_encoder=config.USE_FP16,
                download_root=config.MODEL_PATH,
            )

            # Инициализация VAD. При проблемах с ONNX автоматически откатываемся на PyTorch-версию.
            use_vad_onnx = getattr(config, "USE_VAD_ONNX", True)
            try:
                self.vad_model = load_silero_vad(onnx=use_vad_onnx, opset_version=16)
                self.logger.info(f"VAD инициализирован (onnx={use_vad_onnx})")
            except Exception as vad_exc:
                if use_vad_onnx:
                    self.logger.warn(
                        f"Не удалось загрузить VAD через ONNX: {vad_exc}. "
                        "Переходим на PyTorch VAD."
                    )
                    self.vad_model = load_silero_vad(onnx=False)
                else:
                    raise
            if hasattr(self.vad_model, "to"):
                self.vad_model.to(
                    "cpu"
                )  # Воркеры будут забирать основную нагрузку на CPU

        self.sample_rate = 16000

        # Базовые параметры сегментации
        self.min_silence_len = int(config.MIN_SILENCE_LEN)
        self.min_segment_len = 500
        telephony_min_ms = int(getattr(config, "ASR_TELEPHONY_MIN_SEGMENT_MS", 300))
        preprocessing = str(getattr(config, "PREPROCESSING_PROFILE", "minimal"))
        if preprocessing == "telephony" and telephony_min_ms < self.min_segment_len:
            self.min_segment_len = telephony_min_ms
        self.silence_thresh = int(config.SILENCE_THRESH)
        self.max_segment_len = int(config.MAX_SEGMENT_LEN)
        self.vad_merge_gap_ms = int(getattr(config, "VAD_MERGE_GAP_MS", 500))
        self.chunk_overlap_ms = int(getattr(config, "ASR_CHUNK_OVERLAP_MS", 0))
        if preprocessing == "telephony":
            telephony_min_silence_ms = int(
                getattr(config, "ASR_TELEPHONY_MIN_SILENCE_MS", 350)
            )
            telephony_merge_gap_ms = int(
                getattr(config, "ASR_TELEPHONY_MERGE_GAP_MS", 200)
            )
            telephony_max_segment_ms = int(
                getattr(config, "ASR_TELEPHONY_MAX_SEGMENT_MS", 7000)
            )
            self.min_silence_len = min(self.min_silence_len, telephony_min_silence_ms)
            self.vad_merge_gap_ms = min(self.vad_merge_gap_ms, telephony_merge_gap_ms)
            if telephony_max_segment_ms > 0:
                if self.max_segment_len > 0:
                    self.max_segment_len = min(
                        self.max_segment_len,
                        telephony_max_segment_ms,
                    )
                else:
                    self.max_segment_len = telephony_max_segment_ms
            self.chunk_overlap_ms = max(
                self.chunk_overlap_ms,
                int(getattr(config, "ASR_TELEPHONY_CHUNK_OVERLAP_MS", 250)),
            )
        self.max_retries = 3  # Максимальное количество попыток ресегментации
        self.max_concurrent_tasks = max(1, int(config.CONCURRENT_TASKS))
        limits = getattr(config, "compute_runtime_limits", lambda: {})()
        self.asr_segment_parallelism = limits.get(
            "asr_segment_parallelism", self.max_concurrent_tasks
        )
        if self.asr_segment_parallelism <= 0:
            self.asr_segment_parallelism = 1
        if preprocessing == "telephony":
            self.logger.info(
                "Telephony ASR tuning: min_segment=%dms, min_silence=%dms, merge_gap=%dms, max_segment=%dms, overlap=%dms",
                self.min_segment_len,
                self.min_silence_len,
                self.vad_merge_gap_ms,
                self.max_segment_len,
                self.chunk_overlap_ms,
            )
        self.auto_tune_segmentation = bool(
            getattr(config, "ASR_SEGMENTATION_AUTO_TUNE", True)
        )
        # Lock для VAD — TorchScript VAD не thread-safe (internal state corruption)
        self._vad_lock = threading.Lock()

        # Флаг для разделения сегментов
        self.segment_delimiter = (
            " " if getattr(config, "USE_SEGMENT_DELIMITERS", False) else " "
        )

        # Инициализация сервиса восстановления пунктуации (для e2e-моделей не нужен — пунктуация из коробки)
        self.use_punctuation_restoration = (
            getattr(config, "USE_PUNCTUATION_RESTORATION", True) and not self.is_e2e
        )
        self.punctuation_restorer = None
        self.lexicon_normalizer = None
        if self.use_punctuation_restoration:
            try:
                self.punctuation_restorer = PunctuationRestorer(config)
                self.logger.info("Сервис восстановления пунктуации инициализирован")
            except Exception as e:
                self.logger.warn(
                    f"Не удалось инициализировать сервис пунктуации: {e}. "
                    "Пунктуация будет восстанавливаться базовыми правилами."
                )
        if getattr(config, "ASR_LEXICON_NORMALIZATION_ENABLED", True):
            self.lexicon_normalizer = AsrLexiconNormalizer(config)

    @staticmethod
    def _configure_warnings():
        """Глобальная настройка фильтров предупреждений"""
        warnings.filterwarnings("ignore", category=UserWarning, module="gigaam")
        warnings.filterwarnings("ignore", category=FutureWarning, module="torch")
        warnings.simplefilter(action="ignore", category=FutureWarning)

    @contextmanager
    def _suppress_torch_warnings(self):
        """Контекстный менеджер для подавления предупреждений Torch"""
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", category=UserWarning, module="torch")
            warnings.filterwarnings("ignore", category=UserWarning, module="gigaam")
            yield

    async def download_audio(self, url: str) -> str:
        """Асинхронная загрузка аудиофайла потоковым способом."""
        loop = asyncio.get_event_loop()
        with tempfile.NamedTemporaryFile(delete=False, suffix=".mp3") as tmp:
            tmp_path = tmp.name

        async with aiohttp.ClientSession() as session:
            async with session.get(url) as response:
                response.raise_for_status()
                with open(tmp_path, "wb") as f:
                    async for chunk in response.content.iter_chunked(65536):
                        await loop.run_in_executor(None, f.write, chunk)
        return tmp_path

    async def _convert_to_wav(self, input_path: str, output_path: str):
        """Конвертация в WAV формат с помощью ffmpeg"""
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            input_path,
            "-ar",
            str(self.sample_rate),
            "-ac",
            "1",
            "-loglevel",
            "error",
            output_path,
        ]

        proc = await asyncio.create_subprocess_exec(
            *cmd, stderr=asyncio.subprocess.PIPE
        )

        _, stderr = await proc.communicate()
        if proc.returncode != 0:
            error_msg = stderr.decode().strip()
            raise Exception(f"Ошибка конвертации FFmpeg: {error_msg}")

    def _merge_neighbor_chunks(
        self,
        chunks: List[Tuple[int, int]],
        merge_gap_ms: int | None = None,
        max_segment_len: int | None = None,
    ) -> List[Tuple[int, int]]:
        """Склеивает соседние короткие сегменты, уменьшая число вызовов модели."""
        merge_gap_ms = int(merge_gap_ms or self.vad_merge_gap_ms)
        max_segment_len = int(max_segment_len or self.max_segment_len)
        if not chunks:
            return []

        merged: List[Tuple[int, int]] = []
        current_start, current_end = chunks[0]

        for next_start, next_end in chunks[1:]:
            gap = next_start - current_end
            merged_len = next_end - current_start
            if gap <= merge_gap_ms and merged_len <= max_segment_len:
                current_end = next_end
                continue

            merged.append((current_start, current_end))
            current_start, current_end = next_start, next_end

        merged.append((current_start, current_end))
        return merged

    def _split_chunk_preserving_short_tail(
        self,
        start_ms: int,
        end_ms: int,
        max_segment_len: int | None = None,
        min_segment_len: int | None = None,
    ) -> List[Tuple[int, int]]:
        """Делит длинный chunk без слишком короткого хвоста в конце."""
        max_segment_len = int(max_segment_len or self.max_segment_len)
        min_segment_len = int(min_segment_len or self.min_segment_len)
        if end_ms <= start_ms:
            return []
        if max_segment_len <= 0 or (end_ms - start_ms) <= max_segment_len:
            return [(start_ms, end_ms)]

        chunks: List[Tuple[int, int]] = []
        current = start_ms
        while current < end_ms:
            remaining = end_ms - current
            if remaining <= max_segment_len:
                chunks.append((current, end_ms))
                break

            chunk_end = current + max_segment_len
            tail = end_ms - chunk_end
            if 0 < tail < min_segment_len:
                chunks.append((current, end_ms))
                break

            chunks.append((current, chunk_end))
            current = chunk_end

        return chunks

    def _build_segmentation_params(
        self,
        audio_duration_ms: int,
        segmentation_hints: Optional[dict] = None,
    ) -> dict:
        params = {
            "min_silence_len": int(self.min_silence_len),
            "min_segment_len": int(self.min_segment_len),
            "silence_thresh": int(self.silence_thresh),
            "max_segment_len": int(self.max_segment_len),
            "vad_merge_gap_ms": int(self.vad_merge_gap_ms),
            "chunk_overlap_ms": int(self.chunk_overlap_ms),
        }
        if not self.auto_tune_segmentation:
            return params

        hints = segmentation_hints or {}
        turn_profile = dict(hints.get("turn_profile") or {})
        preprocessing = (
            str(
                hints.get("preprocessing_profile")
                or getattr(self.config, "PREPROCESSING_PROFILE", "minimal")
            )
            .strip()
            .lower()
        )
        p25_turn = float(turn_profile.get("p25_turn_sec", 0.0) or 0.0)
        short_ratio = float(turn_profile.get("short_turn_ratio", 0.0) or 0.0)
        turns_per_min = float(turn_profile.get("turns_per_min", 0.0) or 0.0)
        median_turn = float(turn_profile.get("median_turn_sec", 0.0) or 0.0)

        if preprocessing == "telephony":
            if (
                short_ratio >= 0.35
                or turns_per_min >= 12.0
                or p25_turn <= 1.4
                or (median_turn > 0.0 and median_turn <= 3.2)
            ):
                params["min_silence_len"] = min(params["min_silence_len"], 260)
                params["vad_merge_gap_ms"] = min(params["vad_merge_gap_ms"], 140)
                params["max_segment_len"] = min(params["max_segment_len"], 5200)
                params["chunk_overlap_ms"] = max(params["chunk_overlap_ms"], 220)
            elif turns_per_min >= 9.0 or p25_turn <= 1.8:
                params["min_silence_len"] = min(params["min_silence_len"], 320)
                params["vad_merge_gap_ms"] = min(params["vad_merge_gap_ms"], 180)
                params["max_segment_len"] = min(params["max_segment_len"], 6200)
                params["chunk_overlap_ms"] = max(params["chunk_overlap_ms"], 180)
            else:
                params["min_silence_len"] = min(params["min_silence_len"], 380)
                params["vad_merge_gap_ms"] = min(params["vad_merge_gap_ms"], 220)
                params["max_segment_len"] = min(params["max_segment_len"], 7200)
                params["chunk_overlap_ms"] = max(params["chunk_overlap_ms"], 120)

            if audio_duration_ms >= 300000 and turns_per_min < 10.0:
                params["max_segment_len"] = min(
                    7500, max(5800, params["max_segment_len"])
                )
            if self.asr_segment_parallelism <= 2:
                params["max_segment_len"] = min(
                    8000, max(6500, params["max_segment_len"])
                )

        self.logger.info(
            "ASR auto-tune: min_segment=%dms, min_silence=%dms, merge_gap=%dms, max_segment=%dms, overlap=%dms",
            params["min_segment_len"],
            params["min_silence_len"],
            params["vad_merge_gap_ms"],
            params["max_segment_len"],
            params["chunk_overlap_ms"],
        )
        return params

    @staticmethod
    def _normalize_text_for_overlap(text: str) -> List[str]:
        normalized = (text or "").strip().lower().replace("ё", "е")
        normalized = re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE)
        normalized = re.sub(r"\s+", " ", normalized).strip()
        return normalized.split() if normalized else []

    def _trim_text_overlap(self, previous_text: str, current_text: str) -> str:
        current_text = (current_text or "").strip()
        if not previous_text or not current_text:
            return current_text

        prev_tokens = self._normalize_text_for_overlap(previous_text)
        curr_tokens = self._normalize_text_for_overlap(current_text)
        if not prev_tokens or not curr_tokens:
            return current_text

        max_overlap = min(len(prev_tokens), len(curr_tokens), 10)
        overlap = 0
        for size in range(max_overlap, 0, -1):
            if prev_tokens[-size:] == curr_tokens[:size]:
                overlap = size
                break

        if overlap <= 0:
            return current_text

        raw_tokens = current_text.split()
        if overlap >= len(raw_tokens):
            return ""
        return " ".join(raw_tokens[overlap:]).strip()

    def _expand_chunk_with_overlap(
        self,
        start_ms: int,
        end_ms: int,
        total_ms: int,
        chunk_overlap_ms: int | None = None,
        max_segment_len: int | None = None,
    ) -> Tuple[int, int]:
        overlap = max(0, int(chunk_overlap_ms or self.chunk_overlap_ms))
        if overlap <= 0:
            return start_ms, end_ms
        duration_ms = max(0, end_ms - start_ms)
        overlap_threshold_ms = max(
            4000,
            int((max_segment_len or self.max_segment_len) * 0.85)
            if (max_segment_len or self.max_segment_len) > 0
            else 4000,
        )
        if duration_ms < overlap_threshold_ms:
            return start_ms, end_ms
        return max(0, start_ms - overlap), min(total_ms, end_ms + overlap)

    def _pydub_split_audio(
        self,
        audio: AudioSegment,
        segmentation_params: Optional[dict] = None,
    ) -> List[Tuple[int, int]]:
        """Fallback сегментация через pydub silence detection (без VAD)"""
        params = segmentation_params or {}
        min_silence_len = int(params.get("min_silence_len", self.min_silence_len))
        silence_thresh = int(params.get("silence_thresh", self.silence_thresh))
        max_segment_len = int(params.get("max_segment_len", self.max_segment_len))
        min_segment_len = int(params.get("min_segment_len", self.min_segment_len))
        vad_merge_gap_ms = int(params.get("vad_merge_gap_ms", self.vad_merge_gap_ms))
        chunks = []
        try:
            nonsilent = audio.detect_nonsilent(
                min_silence_len=min_silence_len,
                silence_thresh=silence_thresh,
            )
            for start_ms, end_ms in nonsilent:
                chunks.extend(
                    self._split_chunk_preserving_short_tail(
                        start_ms,
                        end_ms,
                        max_segment_len=max_segment_len,
                        min_segment_len=min_segment_len,
                    )
                )
        except Exception as e:
            self.logger.warn(f"Pydub silence detection failed: {e}, using full audio")
            total_ms = len(audio)
            chunks = self._split_chunk_preserving_short_tail(
                0,
                total_ms,
                max_segment_len=max_segment_len,
                min_segment_len=min_segment_len,
            )
        return (
            self._merge_neighbor_chunks(
                chunks,
                merge_gap_ms=vad_merge_gap_ms,
                max_segment_len=max_segment_len,
            )
            if chunks
            else []
        )

    def _safe_split_audio(
        self,
        audio: AudioSegment,
        threshold: float = 0.5,
        segmentation_params: Optional[dict] = None,
    ) -> List[Tuple[int, int]]:
        """Разбивка аудио с использованием Silero VAD для максимальной точности"""
        params = segmentation_params or {}
        min_segment_len = int(params.get("min_segment_len", self.min_segment_len))
        min_silence_len = int(params.get("min_silence_len", self.min_silence_len))
        max_segment_len = int(params.get("max_segment_len", self.max_segment_len))
        vad_merge_gap_ms = int(params.get("vad_merge_gap_ms", self.vad_merge_gap_ms))
        # Fallback на pydub если VAD модель не загружена
        if self.vad_model is None:
            return self._pydub_split_audio(audio, segmentation_params=params)

        chunks = []

        # Получаем numpy array напрямую из pydub
        samples = torch.tensor(audio.get_array_of_samples(), dtype=torch.float32)

        # Нормализация для VAD (требуется float32 от -1.0 до 1.0)
        # Если аудио стерео - берем только один канал (обычно pydub конвертирует в моно при загрузке)
        if audio.channels > 1:
            samples = samples.view(-1, audio.channels)[:, 0]

        samples = samples / (1 << (8 * audio.sample_width - 1))

        # VAD не thread-safe — TorchScript internal state corruption при параллельных вызовах
        with self._vad_lock:
            speech_timestamps = get_speech_timestamps(
                samples,
                self.vad_model,
                threshold=threshold,
                sampling_rate=self.sample_rate,
                min_speech_duration_ms=min_segment_len,
                min_silence_duration_ms=min_silence_len,
                window_size_samples=512,
            )

        # Преобразуем семплы в миллисекунды для pydub
        for ts in speech_timestamps:
            start_ms = int(ts["start"] / self.sample_rate * 1000)
            end_ms = int(ts["end"] / self.sample_rate * 1000)

            # Проверяем, если кусок слишком длинный для GigaAM - попытаемся разбить
            chunks.extend(
                self._split_chunk_preserving_short_tail(
                    start_ms,
                    end_ms,
                    max_segment_len=max_segment_len,
                    min_segment_len=min_segment_len,
                )
            )

        return self._merge_neighbor_chunks(
            chunks,
            merge_gap_ms=vad_merge_gap_ms,
            max_segment_len=max_segment_len,
        )

    async def _adaptive_split_audio(
        self,
        audio: AudioSegment,
        segmentation_params: Optional[dict] = None,
    ) -> List[Tuple[int, int]]:
        """Сегментация с регулировкой чувствительности (threshold) VAD"""
        loop = asyncio.get_event_loop()
        vad_threshold = 0.5  # Оптимальный порог для VAD по умолчанию
        retries = 0

        while retries < self.max_retries:
            try:
                chunks = await loop.run_in_executor(
                    None,
                    self._safe_split_audio,
                    audio,
                    vad_threshold,
                    segmentation_params,
                )

                # Если VAD ничего не нашел (возможно тихая речь), уменьшаем порог
                if not chunks:
                    if retries == self.max_retries - 1:
                        # В крайнем случае возвращаем весь файл целиком кусками
                        self.logger.warn(
                            "VAD не нашел речь, разбиваем равномерно по длине."
                        )
                        total_ms = len(audio)
                        params = segmentation_params or {}
                        return self._split_chunk_preserving_short_tail(
                            0,
                            total_ms,
                            max_segment_len=int(
                                params.get("max_segment_len", self.max_segment_len)
                            ),
                            min_segment_len=int(
                                params.get("min_segment_len", self.min_segment_len)
                            ),
                        )
                    raise ValueError("Не удалось найти речевые отрезки")

                self.logger.debug(
                    f"Успешная сегментация: "
                    f"порог VAD={vad_threshold:.2f}, "
                    f"сегментов={len(chunks)}"
                )
                return chunks
            except Exception as e:
                self.logger.warn(
                    f"Ошибка сегментации (попытка {retries + 1}/{self.max_retries}): {str(e)}"
                )
                if retries >= self.max_retries - 1:
                    # Fallback: равномерная разбивка без VAD (совместимость Silero VAD с torch 2.8 и т.п.)
                    self.logger.warn("Переход на равномерную сегментацию без VAD.")
                    total_ms = len(audio)
                    params = segmentation_params or {}
                    return self._split_chunk_preserving_short_tail(
                        0,
                        total_ms,
                        max_segment_len=int(
                            params.get("max_segment_len", self.max_segment_len)
                        ),
                        min_segment_len=int(
                            params.get("min_segment_len", self.min_segment_len)
                        ),
                    )
                vad_threshold -= 0.15
                retries += 1

        raise RuntimeError(f"Не удалось разбить аудио после {self.max_retries} попыток")

    async def _transcribe_segment(
        self,
        float_tensor: torch.Tensor,
        min_segment_len: int | None = None,
        max_segment_len: int | None = None,
    ) -> str:
        """Транскрипция сегмента напрямую из тензора памяти, минуя файлы"""
        try:
            min_segment_len = int(min_segment_len or self.min_segment_len)
            max_segment_len = int(max_segment_len or self.max_segment_len)
            num_samples = float_tensor.shape[-1]
            duration_ms = num_samples / self.sample_rate * 1000

            # Проверка длины (только если лимит установлен)
            if max_segment_len > 0:
                max_samples = self.sample_rate * max_segment_len / 1000
                if num_samples > max_samples:
                    self.logger.warn(
                        f"Сегмент ({num_samples / self.sample_rate:.2f}с) превышает "
                        f"рекомендуемый лимит ({max_segment_len / 1000}с), продолжаем обработку"
                    )
            # Проверка минимальной длины
            if duration_ms < min_segment_len:
                self.logger.warn(f"Слишком короткий сегмент: {duration_ms}ms")
                return ""

            # Транскрипция напрямую
            loop = asyncio.get_event_loop()

            def _infer():
                with self._suppress_torch_warnings():
                    with torch.inference_mode():
                        wav = (
                            float_tensor.to(self.model._device)
                            .to(self.model._dtype)
                            .unsqueeze(0)
                        )
                        length = torch.full(
                            [1], wav.shape[-1], device=self.model._device
                        )
                        encoded, encoded_len = self.model.forward(wav, length)
                        return self.model.decoding.decode(
                            self.model.head, encoded, encoded_len
                        )[0]

            result = await loop.run_in_executor(None, _infer)
            if isinstance(result, (list, tuple)):
                result = result[0] if result else ""
            if not isinstance(result, str):
                result = str(result) if result is not None else ""
            return result.strip()

        except Exception as e:
            # Детальная диагностика
            self.logger.error(f"Ошибка транскрипции из памяти: {str(e)}")
            return ""

    async def _process_segment(
        self,
        segment: AudioSegment,
        segment_num: int,
        total_segments: int,
        min_segment_len: int | None = None,
        max_segment_len: int | None = None,
    ) -> str:
        """Обработка одного сегмента из памяти без сохранения на диск"""
        start_time = time.monotonic()
        duration = len(segment)
        log_prefix = f"[Сегмент {segment_num}/{total_segments} | {duration}ms]"
        text = ""

        try:
            if segment_num % 5 == 1 or segment_num == total_segments:
                self.logger.info(f"{log_prefix} Обработка...")

            samples = torch.tensor(segment.get_array_of_samples(), dtype=torch.float32)
            if segment.channels > 1:
                samples = samples.view(-1, segment.channels)[:, 0]

            samples = samples / (1 << (8 * segment.sample_width - 1))

            text = await self._transcribe_segment(
                samples,
                min_segment_len=min_segment_len,
                max_segment_len=max_segment_len,
            )
            del samples

            processing_time = round(time.monotonic() - start_time, 2)
            self.logger.debug(
                f"{log_prefix} Успешно обработан за {processing_time}с\n"
                f"- Результат: {text if text else '<пусто>'}"
            )

        except Exception as e:
            error_time = round(time.monotonic() - start_time, 2)
            self.logger.error(
                f"{log_prefix} Ошибка через {error_time}с: {str(e)}",
                exc_info=self.config.LOG_LEVEL == "DEBUG",
            )

        return text

    async def transcribe(
        self,
        audio_path: str,
        punctuation_mode: str = "basic",
        progress_callback: Optional[Callable[[int, int], Awaitable[None]]] = None,
        preloaded_audio: Optional[AudioSegment] = None,
        segmentation_hints: Optional[dict] = None,
    ) -> dict:
        """Основной метод транскрибации с детальным логированием"""
        device = "GPU" if torch.cuda.is_available() else "CPU"
        self.logger.info(f"Используемое устройство обработки: {device}")
        start_time = time.monotonic()
        result = {
            "transcriptText": "",
            "raw_text": "",
            "textLength": 0,
            "processing_time": 0.0,
            "duration_seconds": 0.0,
            "file_size": round(os.path.getsize(audio_path) / (1024 * 1024), 2),
            "segments": [],
        }

        try:
            if preloaded_audio is not None:
                audio = preloaded_audio
                self.logger.info(
                    "Transcribe: используется preloaded_audio (повторная конвертация пропущена)"
                )
            else:
                with tempfile.NamedTemporaryFile(suffix=".wav") as converted_file:
                    await self._convert_to_wav(audio_path, converted_file.name)
                    loop = asyncio.get_event_loop()
                    audio = await loop.run_in_executor(
                        None, AudioSegment.from_file, converted_file.name
                    )

            # Адаптивная сегментация
            self.logger.info("Начало сегментации аудио...")
            segmentation_params = self._build_segmentation_params(
                audio_duration_ms=len(audio),
                segmentation_hints=segmentation_hints,
            )
            chunks = await self._adaptive_split_audio(
                audio,
                segmentation_params=segmentation_params,
            )
            self.logger.info(f"Успешно разбито на {len(chunks)} сегментов")

            # Семафор для ограничения параллельных задач
            semaphore = asyncio.Semaphore(self.asr_segment_parallelism)
            total_chunks = len(chunks)
            total_audio_ms = len(audio)
            progress_lock = asyncio.Lock()
            completed = [0]  # mutable for closure

            self.logger.info(
                f"Начало транскрипции: {total_chunks} сегментов, "
                f"параллельно={self.asr_segment_parallelism}"
            )

            async def process_with_semaphore(start: int, end: int, i: int):
                async with semaphore:
                    slice_start, slice_end = self._expand_chunk_with_overlap(
                        start,
                        end,
                        total_audio_ms,
                        chunk_overlap_ms=int(
                            segmentation_params.get(
                                "chunk_overlap_ms",
                                self.chunk_overlap_ms,
                            )
                        ),
                        max_segment_len=int(
                            segmentation_params.get(
                                "max_segment_len",
                                self.max_segment_len,
                            )
                        ),
                    )
                    segment = audio[slice_start:slice_end]
                    out = await self._process_segment(
                        segment,
                        i,
                        total_chunks,
                        min_segment_len=int(
                            segmentation_params.get(
                                "min_segment_len",
                                self.min_segment_len,
                            )
                        ),
                        max_segment_len=int(
                            segmentation_params.get(
                                "max_segment_len",
                                self.max_segment_len,
                            )
                        ),
                    )
                    if progress_callback:
                        async with progress_lock:
                            completed[0] += 1
                            await progress_callback(completed[0], total_chunks)
                    return out

            # Создаем и запускаем задачи с ограничением
            tasks = []
            for i, (start, end) in enumerate(chunks):
                tasks.append(process_with_semaphore(start, end, i + 1))

            # Обрабатываем задачи параллельно, сохраняя порядок
            texts = await asyncio.gather(*tasks)

            # Сборка финального текста
            asr_segments = []
            text_parts = []
            previous_text = ""
            for idx, (start, end) in enumerate(chunks):
                seg_text = (texts[idx] or "").strip()
                seg_text = self._trim_text_overlap(previous_text, seg_text)
                if self.lexicon_normalizer is not None:
                    seg_text = self.lexicon_normalizer.normalize_text(seg_text)
                if not seg_text:
                    continue
                text_parts.append(seg_text)
                asr_segments.append(
                    {
                        "start": round(start / 1000.0, 3),
                        "end": round(end / 1000.0, 3),
                        "text": seg_text,
                    }
                )
                previous_text = seg_text

            raw_text = self.segment_delimiter.join(text_parts).strip()
            full_text = raw_text

            # Восстановление пунктуации (e2e-модели уже выводят пунктуацию — пропускаем)
            if not self.is_e2e and punctuation_mode != "none" and full_text:
                try:
                    if punctuation_mode == "basic" or punctuation_mode == "advanced":
                        if self.punctuation_restorer:
                            full_text = self.punctuation_restorer.restore_punctuation(
                                full_text, mode=punctuation_mode
                            )
                            self.logger.debug(
                                f"Пунктуация успешно восстановлена (режим: {punctuation_mode})"
                            )
                        else:
                            # Базовое восстановление пунктуации, если сервис не загружен
                            full_text = self._basic_punctuation_restore(full_text)
                    else:
                        # Неизвестный режим, используем базовый
                        if self.punctuation_restorer:
                            full_text = self.punctuation_restorer.restore_punctuation(
                                full_text, mode="basic"
                            )
                        else:
                            full_text = self._basic_punctuation_restore(full_text)
                except Exception as e:
                    self.logger.warn(f"Ошибка при восстановлении пунктуации: {e}")
                    # Продолжаем с исходным текстом
            elif punctuation_mode == "none":
                self.logger.debug("Восстановление пунктуации отключено")

            if self.lexicon_normalizer is not None:
                full_text = self.lexicon_normalizer.normalize_text(full_text)

            duration_seconds = round(
                len(audio) / 1000.0, 2
            )  # pydub: len() в миллисекундах
            result.update(
                {
                    "transcriptText": full_text,
                    "raw_text": raw_text,
                    "textLength": len(full_text),
                    "processing_time": round(time.monotonic() - start_time, 2),
                    "duration_seconds": duration_seconds,
                    "segments": asr_segments,
                }
            )

            self.logger.info(
                f"Транскрибация завершена за {result['processing_time']}с\n"
                f"Общий текст: {full_text[:200]}{'...' if len(full_text) > 200 else ''}"
            )

        except Exception as e:
            self.logger.error(f"Ошибка транскрибации: {str(e)}", exc_info=True)
            raise

        return result

    async def transcribe_by_time_segments(
        self,
        audio_path: str,
        time_segments: List[dict],
        punctuation_mode: str = "basic",
        progress_callback: Optional[Callable[[int, int], Awaitable[None]]] = None,
        preloaded_audio: Optional[AudioSegment] = None,
        segmentation_hints: Optional[dict] = None,
    ) -> dict:
        """
        Транскрибация по заранее заданным временным сегментам (в секундах).
        Используется для diarization-first пайплайна: сначала роли, потом ASR.
        Параллелит обработку через semaphore по аналогии с transcribe().
        """
        device = "GPU" if torch.cuda.is_available() else "CPU"
        self.logger.info(f"Используемое устройство обработки (segments): {device}")
        start_time = time.monotonic()
        result = {
            "transcriptText": "",
            "raw_text": "",
            "textLength": 0,
            "processing_time": 0.0,
            "duration_seconds": 0.0,
            "file_size": round(os.path.getsize(audio_path) / (1024 * 1024), 2),
            "segments": [],
        }

        if not time_segments:
            return result

        try:
            if preloaded_audio is not None:
                audio = preloaded_audio
                self.logger.info(
                    "transcribe_by_time_segments: используется preloaded_audio (повторная конвертация пропущена)"
                )
            else:
                with tempfile.NamedTemporaryFile(suffix=".wav") as converted_file:
                    await self._convert_to_wav(audio_path, converted_file.name)
                    loop = asyncio.get_event_loop()
                    audio = await loop.run_in_executor(
                        None, AudioSegment.from_file, converted_file.name
                    )

            total_duration_seconds = round(len(audio) / 1000.0, 2)
            total_audio_ms = len(audio)
            segmentation_params = self._build_segmentation_params(
                audio_duration_ms=total_audio_ms,
                segmentation_hints=segmentation_hints,
            )
            sorted_segments = sorted(time_segments, key=lambda x: x.get("start", 0.0))
            total_segments = len(sorted_segments)

            semaphore = asyncio.Semaphore(self.asr_segment_parallelism)
            progress_lock = asyncio.Lock()
            completed = [0]

            async def process_turn(seg: dict, idx: int):
                async with semaphore:
                    start_sec = max(0.0, float(seg.get("start", 0.0)))
                    end_sec = max(start_sec, float(seg.get("end", start_sec)))
                    start_ms = int(start_sec * 1000)
                    end_ms = int(end_sec * 1000)
                    if end_ms <= start_ms:
                        return None

                    chunk_texts = []
                    previous_text = ""
                    for sub_start, sub_end in self._split_chunk_preserving_short_tail(
                        start_ms,
                        end_ms,
                        max_segment_len=int(
                            segmentation_params.get(
                                "max_segment_len",
                                self.max_segment_len,
                            )
                        ),
                        min_segment_len=int(
                            segmentation_params.get(
                                "min_segment_len",
                                self.min_segment_len,
                            )
                        ),
                    ):
                        slice_start, slice_end = self._expand_chunk_with_overlap(
                            sub_start,
                            sub_end,
                            total_audio_ms,
                            chunk_overlap_ms=int(
                                segmentation_params.get(
                                    "chunk_overlap_ms",
                                    self.chunk_overlap_ms,
                                )
                            ),
                            max_segment_len=int(
                                segmentation_params.get(
                                    "max_segment_len",
                                    self.max_segment_len,
                                )
                            ),
                        )
                        segment = audio[slice_start:slice_end]
                        text = await self._process_segment(
                            segment,
                            idx + 1,
                            total_segments,
                            min_segment_len=int(
                                segmentation_params.get(
                                    "min_segment_len",
                                    self.min_segment_len,
                                )
                            ),
                            max_segment_len=int(
                                segmentation_params.get(
                                    "max_segment_len",
                                    self.max_segment_len,
                                )
                            ),
                        )
                        text = self._trim_text_overlap(previous_text, text)
                        if self.lexicon_normalizer is not None:
                            text = self.lexicon_normalizer.normalize_text(text)
                        if text:
                            chunk_texts.append(text.strip())
                            previous_text = text.strip()

                    turn_raw = self.segment_delimiter.join(chunk_texts).strip()
                    if not turn_raw:
                        return None

                    turn_text = turn_raw
                    if not self.is_e2e and punctuation_mode != "none":
                        try:
                            if self.punctuation_restorer:
                                turn_text = (
                                    self.punctuation_restorer.restore_punctuation(
                                        turn_text,
                                        mode=punctuation_mode
                                        if punctuation_mode in ("basic", "advanced")
                                        else "basic",
                                    )
                                )
                            else:
                                turn_text = self._basic_punctuation_restore(turn_text)
                        except Exception as e:
                            self.logger.warn(
                                f"Ошибка пунктуации на сегменте [{start_sec:.2f}-{end_sec:.2f}]: {e}"
                            )

                    if self.lexicon_normalizer is not None:
                        turn_text = self.lexicon_normalizer.normalize_text(turn_text)

                    async with progress_lock:
                        completed[0] += 1
                        if progress_callback:
                            await progress_callback(completed[0], total_segments)

                    return {
                        "start": round(start_sec, 3),
                        "end": round(end_sec, 3),
                        "text": turn_text,
                        "raw_text": turn_raw,
                    }

            tasks = [process_turn(seg, i) for i, seg in enumerate(sorted_segments)]
            results = await asyncio.gather(*tasks)

            output_segments = []
            raw_parts = []
            normalized_parts = []
            for r in results:
                if r is not None:
                    output_segments.append(r)
                    raw_parts.append(r["raw_text"])
                    normalized_parts.append(r["text"])

            raw_text = self.segment_delimiter.join(raw_parts).strip()
            normalized_text = self.segment_delimiter.join(normalized_parts).strip()

            result.update(
                {
                    "transcriptText": normalized_text,
                    "raw_text": raw_text,
                    "textLength": len(normalized_text),
                    "processing_time": round(time.monotonic() - start_time, 2),
                    "duration_seconds": total_duration_seconds,
                    "segments": output_segments,
                }
            )
            self.logger.info(
                f"Segments-first транскрибация завершена за {result['processing_time']}с "
                f"(segments={len(output_segments)})"
            )
        except Exception as e:
            self.logger.error(
                f"Ошибка segments-first транскрибации: {str(e)}", exc_info=True
            )
            raise

        return result

    async def process(self, audio_input: str, punctuation_mode: str = "basic") -> dict:
        """Универсальный метод обработки"""
        if audio_input.startswith(("http://", "https://")):
            local_path = await self.download_audio(audio_input)
            try:
                return await self.transcribe(
                    local_path, punctuation_mode=punctuation_mode
                )
            finally:
                if os.path.exists(local_path):
                    os.remove(local_path)
        else:
            return await self.transcribe(audio_input, punctuation_mode=punctuation_mode)

    def _basic_punctuation_restore(self, text: str) -> str:
        """Базовое восстановление пунктуации без ML модели"""
        if not text:
            return text

        import re

        # Убираем лишние пробелы
        text = re.sub(r"\s+", " ", text).strip()

        # Добавляем точки в конце предложений (по длинным паузам или ключевым словам)
        # Добавляем запятые перед союзами
        text = re.sub(
            r"\s+(и|а|но|однако|который|которая|которое|что|чтобы)\s+",
            r", \1 ",
            text,
            flags=re.IGNORECASE,
        )

        # Добавляем точку в конце, если её нет
        if text and text[-1] not in ".!?":
            text += "."

        # Исправляем пробелы вокруг знаков препинания
        text = re.sub(r"\s+([,.!?;:])", r"\1", text)
        text = re.sub(r"([,.!?;:])([^\s])", r"\1 \2", text)

        return text.strip()

    def close(self):
        """Корректная выгрузка модели и освобождение памяти"""
        try:
            if hasattr(self, "model"):
                del self.model  # Удаляем модель
                self.model = None
            if hasattr(self, "vad_model"):
                del self.vad_model
                self.vad_model = None
            if hasattr(self, "punctuation_restorer") and self.punctuation_restorer:
                self.punctuation_restorer.close()
            # Проверяем доступность GPU напрямую
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            gc.collect()  # Принудительная сборка мусора
            self.logger.info("Модель успешно выгружена из памяти")
        except Exception as e:
            self.logger.error(f"Ошибка при выгрузке модели: {str(e)}")

    def __del__(self):
        """Деструктор для гарантии выгрузки"""
        self.close()
