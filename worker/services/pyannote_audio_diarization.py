from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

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
                "pyannote/speaker-diarization-3.1",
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
        self.allow_cpu = bool(getattr(config, "PYANNOTE_AUDIO_ALLOW_CPU", False))
        self.hf_token = (
            str(getattr(config, "PYANNOTE_HF_TOKEN", "")).strip()
            or os.getenv("HF_TOKEN", "").strip()
            or os.getenv("HUGGINGFACE_HUB_TOKEN", "").strip()
        )

        self._pipeline = None
        self._resolved_device = self._resolve_device()

    def _resolve_device(self) -> str:
        if self.device == "auto":
            return "cuda" if torch.cuda.is_available() else "cpu"
        if self.device == "cuda" and not torch.cuda.is_available():
            return "cpu"
        return self.device

    def _load_pipeline(self) -> None:
        if self._pipeline is not None:
            return

        if self._resolved_device == "cpu" and not self.allow_cpu:
            raise RuntimeError(
                "pyannote.audio настроен на CPU, но PYANNOTE_AUDIO_ALLOW_CPU=false"
            )

        if self.model_id.startswith("pyannote/") and not self.hf_token:
            raise RuntimeError("Для pyannote.audio требуется PYANNOTE_HF_TOKEN")

        from pyannote.audio import Pipeline

        kwargs: Dict[str, Any] = {"cache_dir": self.cache_dir}
        if self.hf_token:
            kwargs["use_auth_token"] = self.hf_token

        self.logger.info(
            "Загрузка pyannote.audio pipeline: model=%s, device=%s",
            self.model_id,
            self._resolved_device,
        )
        self._pipeline = Pipeline.from_pretrained(self.model_id, **kwargs)
        self._pipeline.to(torch.device(self._resolved_device))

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

        diarization = self._pipeline(audio_input, **infer_kwargs)

        raw_segments: List[Dict[str, Any]] = []
        for turn, _, speaker in diarization.itertracks(yield_label=True):
            start = float(turn.start)
            end = float(turn.end)
            if end <= start:
                continue
            raw_segments.append({"start": start, "end": end, "speaker": str(speaker)})

        if not raw_segments:
            return []
        return self._normalize_segments(raw_segments)
