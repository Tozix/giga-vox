"""Voiceprint enrollment & matching service.

Зачем: для звонков one-and-the-same operator с разными клиентами лексические
правила role-labeler'а — это оверфит. Если оператора однажды записать
(10-30 секунд его речи), его эмбеддинг сохраняется и далее роль
оператор/клиент определяется **акустически** сравнением эмбеддингов кластеров
диаризации с эталоном.

Хранение: `worker/voiceprints/<company_id>.json` — один файл на компанию,
массив операторов. Модель — wespeaker english (ResNet221_LM, 256-dim), та же,
что внутри `WeSpeakerDiarizationService`. Эмбеддинги L2-нормализованы.

API:
    svc = VoiceprintService(config)
    svc.enroll(company_id, name, audio_paths=[...])  # сохранит/обновит
    voiceprints = svc.load_for_company(company_id)   # {name: embedding}
    match = svc.match(query_emb, voiceprints)         # (name, similarity) | None
    hints = svc.match_diarization(audio_path, segments, company_id)
        # {speaker_id: (name, similarity) | None}

Гейт фичи: `VOICEPRINT_ENABLED` (default False). Без флага сервис не вызывается
в пайплайне — никакого риска регрессии на компаниях без voiceprint'ов.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np

from config.config import Config
from logger import NestLogger

_COMPANY_ID_RE = re.compile(r"company[_\-]([a-f0-9\-]{16,})", re.IGNORECASE)

EmbeddingDict = Dict[str, np.ndarray]
MatchResult = Optional[Tuple[str, float]]


class VoiceprintService:
    def __init__(self, config: Config, logger: Optional[NestLogger] = None):
        self.config = config
        self.logger = logger or NestLogger(
            name="VoiceprintService", level=config.LOG_LEVEL, context="Voiceprint"
        )
        raw_dir = str(getattr(config, "VOICEPRINT_DIR", "")).strip()
        if not raw_dir:
            raw_dir = str(Path(config.BASE_DIR) / "voiceprints")
        self.voiceprints_dir = Path(raw_dir)
        self.match_threshold = float(
            getattr(config, "VOICEPRINT_MATCH_THRESHOLD", 0.7) or 0.7
        )
        self.min_speaker_duration_sec = float(
            getattr(config, "VOICEPRINT_MIN_SPEAKER_DURATION_SEC", 1.0) or 1.0
        )
        self.max_ranges_per_speaker = int(
            getattr(config, "VOICEPRINT_MAX_RANGES_PER_SPEAKER", 20) or 20
        )
        self._ws_service: Any = None
        self._ws_lock = threading.Lock()

    # ── company id parsing ──────────────────────────────────────────────

    @staticmethod
    def extract_company_id(url_or_path: Optional[str]) -> Optional[str]:
        """Извлекает company_id из url/пути вида .../company_<uuid>/... ."""
        if not url_or_path:
            return None
        m = _COMPANY_ID_RE.search(str(url_or_path))
        return m.group(1) if m else None

    # ── lazy embedding model ────────────────────────────────────────────

    def _get_embedder(self) -> Any:
        """Lazy-инициализация wespeaker для извлечения эмбеддингов.

        Возвращает экземпляр WeSpeakerDiarizationService с уже загруженной
        моделью. Метод `_extract_embeddings(wav_path, [(start, end, idx), ...])`
        даёт нам L2-нормализованные 256-dim эмбеддинги.
        """
        if self._ws_service is not None:
            return self._ws_service
        with self._ws_lock:
            if self._ws_service is not None:
                return self._ws_service
            from services.wespeaker_diarization import WeSpeakerDiarizationService

            svc = WeSpeakerDiarizationService(self.config)
            svc._init_model()
            self._ws_service = svc
            self.logger.info("VoiceprintService: wespeaker embedder инициализирован")
        return self._ws_service

    # ── audio prep ──────────────────────────────────────────────────────

    @staticmethod
    def _ensure_wav_16k_mono(audio_path: str) -> Tuple[str, bool]:
        """Конвертирует в 16kHz mono WAV если нужно. Возвращает (path, is_temp)."""
        try:
            import torchaudio

            info = torchaudio.info(audio_path)
            if (
                audio_path.lower().endswith(".wav")
                and info.sample_rate == 16000
                and info.num_channels == 1
            ):
                return audio_path, False
        except Exception:
            pass

        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        cmd = [
            "ffmpeg", "-y", "-i", audio_path,
            "-ar", "16000", "-ac", "1",
            "-loglevel", "error", tmp.name,
        ]
        subprocess.run(cmd, check=True)
        return tmp.name, True

    def _extract_mean_embedding(
        self, wav_path: str, time_ranges_sec: List[Tuple[float, float]]
    ) -> Optional[np.ndarray]:
        """Извлекает эмбеддинги для всех ranges, возвращает усреднённый L2-norm."""
        ranges = [(float(s), float(e)) for s, e in time_ranges_sec if e > s]
        if not ranges:
            return None
        subsegments = [(s, e, i) for i, (s, e) in enumerate(ranges)]
        embs = self._get_embedder()._extract_embeddings(wav_path, subsegments)
        if embs is None or len(embs) == 0:
            return None
        mean_emb = embs.mean(axis=0).astype(np.float32)
        norm = float(np.linalg.norm(mean_emb))
        if norm < 1e-8:
            return None
        return mean_emb / norm

    # ── storage ─────────────────────────────────────────────────────────

    def _file_for_company(self, company_id: str) -> Path:
        return self.voiceprints_dir / f"{company_id}.json"

    def load_for_company(
        self, company_id: str, *, as_full: bool = False
    ) -> Union[EmbeddingDict, Dict[str, Any]]:
        """Возвращает {name: embedding} или (as_full=True) полный JSON-объект."""
        path = self._file_for_company(company_id)
        if not path.exists():
            return {} if not as_full else {"company_id": company_id, "operators": []}
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if as_full:
            return data
        out: EmbeddingDict = {}
        for op in data.get("operators", []) or []:
            try:
                emb = np.asarray(op["embedding"], dtype=np.float32)
                if emb.ndim == 1 and emb.size > 0:
                    out[str(op.get("name", "operator"))] = emb
            except Exception as exc:
                self.logger.warn(
                    "Не удалось распарсить voiceprint %s: %s",
                    op.get("name"),
                    exc,
                )
        return out

    def _save(self, company_id: str, data: Dict[str, Any]) -> None:
        self.voiceprints_dir.mkdir(parents=True, exist_ok=True)
        path = self._file_for_company(company_id)
        with path.open("w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    # ── enrollment ──────────────────────────────────────────────────────

    def enroll(
        self,
        company_id: str,
        name: str,
        audio_paths: List[str],
        time_ranges_per_audio: Optional[List[Optional[List[Tuple[float, float]]]]] = None,
        overwrite: bool = True,
    ) -> Dict[str, Any]:
        """Регистрирует voiceprint оператора. Усредняет эмбеддинги по сэмплам.

        audio_paths — один или несколько сэмплов речи оператора.
        time_ranges_per_audio[i] — список (start, end) секунд для i-го файла;
        None означает «весь файл». Если файл = весь файл оператора, можно None.
        """
        if not company_id or not name or not audio_paths:
            raise ValueError("company_id, name, и audio_paths обязательны")
        ranges_list = time_ranges_per_audio or [None] * len(audio_paths)
        if len(ranges_list) != len(audio_paths):
            raise ValueError("len(time_ranges_per_audio) должно совпадать с len(audio_paths)")

        sample_embs: List[np.ndarray] = []
        tmp_files: List[str] = []
        try:
            for audio_path, ranges in zip(audio_paths, ranges_list):
                wav_path, is_temp = self._ensure_wav_16k_mono(audio_path)
                if is_temp:
                    tmp_files.append(wav_path)
                if ranges is None:
                    import torchaudio
                    info = torchaudio.info(wav_path)
                    dur = info.num_frames / info.sample_rate
                    ranges = [(0.0, float(dur))]
                emb = self._extract_mean_embedding(wav_path, ranges)
                if emb is None:
                    self.logger.warn(
                        "Voiceprint enroll: не извлёкся эмбеддинг из %s", audio_path
                    )
                    continue
                sample_embs.append(emb)
        finally:
            for f in tmp_files:
                try:
                    os.unlink(f)
                except OSError:
                    pass

        if not sample_embs:
            raise RuntimeError(
                f"Voiceprint enroll: не получили ни одного эмбеддинга для '{name}'"
            )

        avg = np.mean(np.stack(sample_embs), axis=0).astype(np.float32)
        norm = float(np.linalg.norm(avg))
        if norm < 1e-8:
            raise RuntimeError("Усреднённый эмбеддинг нулевой — что-то не так с входными аудио")
        avg = avg / norm

        data = self.load_for_company(company_id, as_full=True)
        operators = data.setdefault("operators", [])
        entry = {
            "name": name,
            "embedding": [round(float(x), 6) for x in avg.tolist()],
            "samples_count": len(sample_embs),
            "embedding_dim": int(avg.shape[0]),
            "enrolled_at": datetime.now(timezone.utc).isoformat(),
        }
        existing_idx = next(
            (i for i, op in enumerate(operators) if op.get("name") == name), None
        )
        if existing_idx is not None:
            if not overwrite:
                raise RuntimeError(
                    f"Voiceprint '{name}' уже существует для company={company_id}; "
                    "используйте overwrite=True для замены"
                )
            operators[existing_idx] = entry
            action = "updated"
        else:
            operators.append(entry)
            action = "created"
        data.setdefault("company_id", company_id)
        data.setdefault("model", "wespeaker-english-resnet221")
        data["embedding_dim"] = int(avg.shape[0])
        self._save(company_id, data)
        self.logger.info(
            "Voiceprint %s для '%s' (company=%s, samples=%d)",
            action, name, company_id, len(sample_embs),
        )
        return entry

    # ── matching ────────────────────────────────────────────────────────

    def match(
        self,
        query_emb: np.ndarray,
        voiceprints: EmbeddingDict,
        threshold: Optional[float] = None,
    ) -> MatchResult:
        """Возвращает (name, cosine_similarity) или None."""
        if not voiceprints or query_emb is None or query_emb.size == 0:
            return None
        thr = self.match_threshold if threshold is None else float(threshold)
        q_norm = float(np.linalg.norm(query_emb))
        if q_norm < 1e-8:
            return None
        q = query_emb / q_norm
        best_name, best_sim = None, -1.0
        for name, emb in voiceprints.items():
            emb_norm = float(np.linalg.norm(emb))
            if emb_norm < 1e-8:
                continue
            sim = float(np.dot(q, emb / emb_norm))
            if sim > best_sim:
                best_name, best_sim = name, sim
        if best_name is not None and best_sim >= thr:
            return best_name, best_sim
        return None

    def match_diarization(
        self,
        audio_path: str,
        diarization_segments: List[Dict[str, Any]],
        company_id: str,
    ) -> Dict[int, MatchResult]:
        """Для каждого speaker_id из диаризации — поиск ближайшего voiceprint'а."""
        voiceprints = self.load_for_company(company_id)
        if not voiceprints:
            return {}
        by_speaker: Dict[int, List[Tuple[float, float]]] = {}
        for seg in diarization_segments:
            sid_raw = seg.get("speaker_id")
            if sid_raw is None:
                sid_raw = seg.get("speaker")
            try:
                sid = int(sid_raw)
            except (TypeError, ValueError):
                continue
            try:
                start = float(seg.get("start", 0.0))
                end = float(seg.get("end", 0.0))
            except (TypeError, ValueError):
                continue
            if end > start:
                by_speaker.setdefault(sid, []).append((start, end))
        if not by_speaker:
            return {}

        wav_path, is_temp = self._ensure_wav_16k_mono(audio_path)
        try:
            results: Dict[int, MatchResult] = {}
            for sid, ranges in by_speaker.items():
                total_dur = sum(e - s for s, e in ranges)
                if total_dur < self.min_speaker_duration_sec:
                    results[sid] = None
                    continue
                ranges_sorted = sorted(ranges, key=lambda r: r[1] - r[0], reverse=True)
                selected = ranges_sorted[: self.max_ranges_per_speaker]
                emb = self._extract_mean_embedding(wav_path, selected)
                if emb is None:
                    results[sid] = None
                    continue
                results[sid] = self.match(emb, voiceprints)
            return results
        finally:
            if is_temp:
                try:
                    os.unlink(wav_path)
                except OSError:
                    pass

    @staticmethod
    def to_role_hints(matches: Dict[int, MatchResult]) -> Dict[int, str]:
        """Преобразует voiceprint-матчи в hints для role-labeler'а.

        Логика: speaker_id, имевший positive match с voiceprint'ом
        оператора, помечается 'operator'; остальные = 'client'.
        Если оба кластера матчат разные voiceprint'ы — берём более уверенный
        как оператора, остальные как клиентов (multi-operator вызовы редки).
        """
        if not matches:
            return {}
        matched = [(sid, name, sim) for sid, m in matches.items() if m is not None for name, sim in [m]]
        if not matched:
            return {}
        matched.sort(key=lambda x: x[2], reverse=True)
        op_sid = matched[0][0]
        hints: Dict[int, str] = {op_sid: "operator"}
        for sid in matches.keys():
            if sid != op_sid:
                hints[sid] = "client"
        return hints
