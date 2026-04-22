from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from typing import Any, Dict, List, Optional

from pydub import AudioSegment

from config.config import Config
from logger import NestLogger
from services.audio_utils import _is_already_16k_mono_wav_fast


def _prepare_wav_16k_mono(audio_path: str, out_path: str) -> None:
    audio = AudioSegment.from_file(audio_path)
    audio = audio.set_frame_rate(16000).set_channels(1).set_sample_width(2)
    audio.export(out_path, format="wav")


class PyannoteRSDiarizationService:
    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="PyannoteRSDiarization",
            level=config.LOG_LEVEL,
            context="PyannoteRS",
        )
        self.binary = str(getattr(config, "PYANNOTE_RS_BINARY", "pyannote-rs")).strip()
        self.timeout_sec = int(getattr(config, "PYANNOTE_RS_TIMEOUT_SEC", 180))
        self.model_id = str(
            getattr(
                config,
                "PYANNOTE_RS_MODEL_ID",
                "pyannote/speaker-diarization-community-1",
            )
        ).strip()
        self.cache_dir = str(
            getattr(
                config, "PYANNOTE_RS_CACHE_DIR", os.path.join(config.MODEL_PATH, "hf")
            )
        ).strip()

        self._resolved_binary = self._resolve_binary()

    def _resolve_binary(self) -> str:
        if os.path.isabs(self.binary):
            if not os.path.exists(self.binary):
                raise RuntimeError(f"Не найден бинарь pyannote-rs: {self.binary}")
            return self.binary

        resolved = shutil.which(self.binary)
        if resolved:
            return resolved
        raise RuntimeError(
            f"Не найден бинарь pyannote-rs в PATH: {self.binary}. "
            "Установите бинарь через scripts/install_pyannote_rs.sh."
        )

    def _build_env(self) -> Dict[str, str]:
        env = os.environ.copy()
        token = (
            str(getattr(self.config, "PYANNOTE_HF_TOKEN", "")).strip()
            or env.get("HF_TOKEN", "").strip()
            or env.get("HUGGINGFACE_HUB_TOKEN", "").strip()
        )
        if token:
            env["HF_TOKEN"] = token
            env["HUGGINGFACE_HUB_TOKEN"] = token
        if self.cache_dir:
            env["HF_HOME"] = self.cache_dir
            env["HUGGINGFACE_HUB_CACHE"] = self.cache_dir
        return env

    @staticmethod
    def _speaker_args(
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
    ) -> List[str]:
        if speaker_mode == "fixed_2":
            return ["--num-speakers", str(int(num_speakers or 2))]
        if max_speakers and int(max_speakers) > 1:
            return ["--max-speakers", str(int(max_speakers))]
        return []

    def _build_command_candidates(
        self,
        audio_path: str,
        output_json_path: str,
        speaker_mode: str,
        num_speakers: Optional[int],
        max_speakers: Optional[int],
    ) -> List[List[str]]:
        speaker_args = self._speaker_args(speaker_mode, num_speakers, max_speakers)
        model_args = ["--model", self.model_id] if self.model_id else []

        return [
            [
                self._resolved_binary,
                "diarize",
                "--input",
                audio_path,
                "--output",
                output_json_path,
                "--output-format",
                "json",
                *speaker_args,
                *model_args,
            ],
            [
                self._resolved_binary,
                "diarize",
                audio_path,
                "--output",
                output_json_path,
                "--format",
                "json",
                *speaker_args,
                *model_args,
            ],
            [
                self._resolved_binary,
                "infer",
                "--audio",
                audio_path,
                "--output",
                output_json_path,
                *speaker_args,
                *model_args,
            ],
            [
                self._resolved_binary,
                audio_path,
                "--output",
                output_json_path,
                *speaker_args,
                *model_args,
            ],
            [
                self._resolved_binary,
                "diarize",
                "--input",
                audio_path,
                *speaker_args,
                *model_args,
            ],
        ]

    @staticmethod
    def _parse_rttm_lines(text: str) -> List[Dict[str, Any]]:
        segments: List[Dict[str, Any]] = []
        for line in (text or "").splitlines():
            line = line.strip()
            if not line or not line.startswith("SPEAKER"):
                continue
            parts = line.split()
            if len(parts) < 8:
                continue
            try:
                start = float(parts[3])
                duration = float(parts[4])
                label = parts[7]
            except Exception:
                continue
            end = start + max(0.0, duration)
            segments.append({"start": start, "end": end, "speaker": label})
        return segments

    @staticmethod
    def _extract_segments_from_payload(payload: Any) -> List[Dict[str, Any]]:
        raw_segments: Any = payload
        if isinstance(payload, dict):
            for key in ("segments", "diarization", "items", "turns", "result"):
                if key in payload:
                    raw_segments = payload[key]
                    break

        if not isinstance(raw_segments, list):
            return []

        parsed: List[Dict[str, Any]] = []
        for seg in raw_segments:
            if not isinstance(seg, dict):
                continue
            start = seg.get(
                "start", seg.get("start_sec", seg.get("begin", seg.get("from")))
            )
            end = seg.get("end", seg.get("end_sec", seg.get("to")))
            dur = seg.get("duration")
            speaker = seg.get(
                "speaker", seg.get("speaker_id", seg.get("label", "SPEAKER_01"))
            )
            try:
                start_f = float(start)
                if end is None and dur is not None:
                    end_f = start_f + float(dur)
                else:
                    end_f = float(end)
            except Exception:
                continue
            if end_f <= start_f:
                continue
            parsed.append({"start": start_f, "end": end_f, "speaker": str(speaker)})
        return parsed

    def _normalize_segments(
        self, segments: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        ordered = sorted(segments, key=lambda x: float(x["start"]))
        if not ordered:
            return []

        label_map: Dict[str, int] = {}
        next_id = 1
        normalized: List[Dict[str, Any]] = []
        for seg in ordered:
            label = str(seg.get("speaker", "SPEAKER_01"))
            if label not in label_map:
                label_map[label] = next_id
                next_id += 1
            sid = label_map[label]
            normalized.append(
                {
                    "start": round(float(seg["start"]), 3),
                    "end": round(float(seg["end"]), 3),
                    "speaker_id": sid,
                    "speaker": f"SPEAKER {sid}",
                }
            )
        return normalized

    def diarize(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        env = self._build_env()
        prepared_audio = audio_path
        output_json_path = tempfile.mktemp(suffix=".json")
        temp_wav: Optional[str] = None

        if not _is_already_16k_mono_wav_fast(audio_path):
            temp_wav = tempfile.mktemp(suffix=".wav")
            _prepare_wav_16k_mono(audio_path, temp_wav)
            prepared_audio = temp_wav

        candidates = self._build_command_candidates(
            audio_path=prepared_audio,
            output_json_path=output_json_path,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
        )

        errors: List[str] = []
        parsed_segments: List[Dict[str, Any]] = []

        try:
            for cmd in candidates:
                try:
                    proc = subprocess.run(
                        cmd,
                        capture_output=True,
                        text=True,
                        timeout=self.timeout_sec,
                        env=env,
                        check=False,
                    )
                except subprocess.TimeoutExpired:
                    errors.append(f"таймаут: {' '.join(cmd)}")
                    continue
                except Exception as exc:
                    errors.append(f"ошибка запуска ({' '.join(cmd)}): {exc}")
                    continue

                if proc.returncode != 0:
                    err = (proc.stderr or proc.stdout or "").strip()
                    errors.append(f"rc={proc.returncode}: {err[:250]}")
                    continue

                payload: Any = None
                if os.path.exists(output_json_path):
                    try:
                        with open(output_json_path, "r", encoding="utf-8") as f:
                            payload = json.load(f)
                    except Exception:
                        payload = None

                if payload is None and proc.stdout.strip():
                    try:
                        payload = json.loads(proc.stdout)
                    except Exception:
                        payload = None

                if payload is not None:
                    parsed_segments = self._extract_segments_from_payload(payload)
                if not parsed_segments:
                    parsed_segments = self._parse_rttm_lines(proc.stdout)
                if not parsed_segments:
                    parsed_segments = self._parse_rttm_lines(proc.stderr)

                if parsed_segments:
                    break

            if not parsed_segments:
                raise RuntimeError(
                    f"pyannote-rs не вернул сегменты. Последние ошибки: {errors[-3:]}"
                )

            return self._normalize_segments(parsed_segments)
        finally:
            if os.path.exists(output_json_path):
                try:
                    os.remove(output_json_path)
                except Exception:
                    pass
            if temp_wav and os.path.exists(temp_wav):
                try:
                    os.remove(temp_wav)
                except Exception:
                    pass
