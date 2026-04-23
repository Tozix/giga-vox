from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Tuple

import torch

from config.config import Config
from logger import NestLogger


class PyannoteAudioDiarizationService:
    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="PyannoteAudioDiarization",
            level=config.LOG_LEVEL,
            context="PyannoteAudio",
        )
        self.model_id = str(
            getattr(
                config,
                "PYANNOTE_AUDIO_MODEL_ID",
                "pyannote/speaker-diarization-community-1",
            )
        ).strip()
        self.cache_dir = str(
            getattr(
                config,
                "PYANNOTE_AUDIO_CACHE_DIR",
                os.path.join(config.MODEL_PATH, "hf"),
            )
        ).strip()
        self.device = (
            str(getattr(config, "PYANNOTE_AUDIO_DEVICE", "auto")).strip().lower()
        )
        self.allow_cpu = bool(getattr(config, "PYANNOTE_AUDIO_ALLOW_CPU", True))
        self.hf_token = (
            str(getattr(config, "PYANNOTE_HF_TOKEN", "")).strip()
            or os.getenv("HF_TOKEN", "").strip()
            or os.getenv("HUGGINGFACE_HUB_TOKEN", "").strip()
        )
        self.local_model_path = str(
            getattr(config, "PYANNOTE_AUDIO_LOCAL_MODEL_PATH", "")
        ).strip()
        self.use_exclusive = bool(getattr(config, "PYANNOTE_AUDIO_USE_EXCLUSIVE", True))

        self._pipeline = None
        self._resolved_device = self._resolve_device()
        self._is_v4_pipeline: Optional[bool] = None
        self._last_exclusive_segments: List[Dict[str, Any]] = []
        self._last_diagnostics: Dict[str, Any] = {}

    def _resolve_device(self) -> str:
        if self.device == "auto":
            return "cuda" if torch.cuda.is_available() else "cpu"
        if self.device == "cuda" and not torch.cuda.is_available():
            return "cpu"
        return self.device

    def _detect_v4(self) -> bool:
        try:
            import pyannote.audio

            version = getattr(pyannote.audio, "__version__", "0.0.0")
            parts = version.split(".")[:2]
            major = int(parts[0]) if parts else 0
            return major >= 4
        except Exception:
            return False

    def _load_pipeline(self) -> None:
        if self._pipeline is not None:
            return

        if self._resolved_device == "cpu" and not self.allow_cpu:
            raise RuntimeError(
                "pyannote.audio настроен на CPU, но PYANNOTE_AUDIO_ALLOW_CPU=false"
            )

        from pyannote.audio import Pipeline

        kwargs: Dict[str, Any] = {}

        model_source = self.local_model_path or self.model_id

        if self.local_model_path:
            if not os.path.isdir(self.local_model_path):
                raise RuntimeError(
                    f"Локальная модель не найдена: {self.local_model_path}"
                )
            self.logger.info(
                "Загрузка pyannote.audio pipeline из локального пути: %s",
                self.local_model_path,
            )
        elif self.model_id.startswith("pyannote/") and not self.hf_token:
            raise RuntimeError("Для pyannote.audio требуется PYANNOTE_HF_TOKEN")

        is_v4_api = self._detect_v4()
        if self.hf_token and not self.local_model_path:
            token_kwarg = "token" if is_v4_api else "use_auth_token"
            kwargs[token_kwarg] = self.hf_token

        if self.cache_dir and not self.local_model_path:
            kwargs["cache_dir"] = self.cache_dir

        self.logger.info(
            "Загрузка pyannote.audio pipeline: model=%s, device=%s, local=%s, v4_api=%s",
            model_source,
            self._resolved_device,
            bool(self.local_model_path),
            is_v4_api,
        )
        self._pipeline = Pipeline.from_pretrained(model_source, **kwargs)
        self._pipeline.to(torch.device(self._resolved_device))

        self._is_v4_pipeline = self._detect_v4()
        self.logger.info(
            "pyannote.audio pipeline загружен (v4=%s, model=%s)",
            self._is_v4_pipeline,
            model_source,
        )

    def _build_input(self, audio_path: str) -> Dict[str, Any]:
        import torchaudio
        import torchaudio.functional as F

        waveform, sample_rate = torchaudio.load(audio_path)
        if waveform.size(0) > 1:
            waveform = waveform.mean(dim=0, keepdim=True)
        if sample_rate != 16000:
            waveform = F.resample(waveform, sample_rate, 16000)
            sample_rate = 16000

        return {
            "waveform": waveform,
            "sample_rate": sample_rate,
        }

    @staticmethod
    def _normalize_segments(raw_segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        ordered = sorted(raw_segments, key=lambda x: float(x["start"]))
        label_map: Dict[str, int] = {}
        next_id = 1
        result: List[Dict[str, Any]] = []

        for seg in ordered:
            label = str(seg.get("speaker", "SPEAKER_01"))
            if label not in label_map:
                label_map[label] = next_id
                next_id += 1
            sid = label_map[label]
            result.append(
                {
                    "start": round(float(seg["start"]), 3),
                    "end": round(float(seg["end"]), 3),
                    "speaker_id": sid,
                    "speaker": f"SPEAKER {sid}",
                }
            )

        return result

    def _extract_segments_v3(
        self, diarization: Any
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        raw_segments: List[Dict[str, Any]] = []
        for turn, _, speaker in diarization.itertracks(yield_label=True):
            start = float(turn.start)
            end = float(turn.end)
            if end <= start:
                continue
            raw_segments.append({"start": start, "end": end, "speaker": str(speaker)})
        return raw_segments, []

    def _extract_segments_v4(
        self, output: Any
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        regular: List[Dict[str, Any]] = []
        exclusive: List[Dict[str, Any]] = []

        annotation = getattr(output, "speaker_diarization", None)
        if annotation is not None:
            for turn, _, speaker in annotation.itertracks(yield_label=True):
                start = float(turn.start)
                end = float(turn.end)
                if end <= start:
                    continue
                regular.append({"start": start, "end": end, "speaker": str(speaker)})

        exclusive_annotation = getattr(output, "exclusive_speaker_diarization", None)
        if exclusive_annotation is not None:
            for turn, _, speaker in exclusive_annotation.itertracks(yield_label=True):
                start = float(turn.start)
                end = float(turn.end)
                if end <= start:
                    continue
                exclusive.append({"start": start, "end": end, "speaker": str(speaker)})

        if not regular and annotation is None:
            if hasattr(output, "itertracks"):
                for turn, _, speaker in output.itertracks(yield_label=True):
                    start = float(turn.start)
                    end = float(turn.end)
                    if end <= start:
                        continue
                    regular.append(
                        {"start": start, "end": end, "speaker": str(speaker)}
                    )

        return regular, exclusive

    def diarize(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        self._load_pipeline()
        if self._pipeline is None:
            raise RuntimeError("pyannote.audio pipeline не инициализирован")

        audio_input = self._build_input(audio_path)

        infer_kwargs: Dict[str, Any] = {}
        if speaker_mode == "fixed_2":
            infer_kwargs["num_speakers"] = int(num_speakers or 2)
        elif max_speakers and int(max_speakers) > 1:
            infer_kwargs["min_speakers"] = 1
            infer_kwargs["max_speakers"] = int(max_speakers)

        output = self._pipeline(audio_input, **infer_kwargs)

        is_v4 = self._is_v4_pipeline is True
        if is_v4:
            regular_segments, exclusive_segments = self._extract_segments_v4(output)
        else:
            regular_segments, exclusive_segments = self._extract_segments_v3(output)

        use_exclusive = bool(exclusive_segments and self.use_exclusive)
        timeline_choice = "exclusive" if use_exclusive else "regular"

        if use_exclusive:
            self.logger.info(
                "pyannote.audio: exclusive diarization (%d сегментов) выбрана для ASR reconciliation",
                len(exclusive_segments),
            )
            self._last_exclusive_segments = exclusive_segments
        else:
            self._last_exclusive_segments = []

        self._last_diagnostics = {
            "is_v4": is_v4,
            "regular_segments_count": len(regular_segments),
            "exclusive_segments_count": len(exclusive_segments),
            "timeline_choice": timeline_choice,
            "use_exclusive_config": self.use_exclusive,
            "model_id": self.model_id,
            "device": self._resolved_device,
            "local_model": bool(self.local_model_path),
        }

        if not regular_segments:
            return []
        return self._normalize_segments(regular_segments)

    def get_exclusive_segments(self) -> List[Dict[str, Any]]:
        exclusive = getattr(self, "_last_exclusive_segments", [])
        if exclusive:
            return self._normalize_segments(exclusive)
        return []

    def get_diagnostics(self) -> Dict[str, Any]:
        return dict(self._last_diagnostics)
