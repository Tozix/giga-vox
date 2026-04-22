from __future__ import annotations

import os
import sys
import tempfile
from importlib.machinery import ModuleSpec
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch

from config.config import Config
from logger import NestLogger
from services.audio_utils import _is_already_16k_mono_wav_fast


def _find_wespeaker_package_path() -> list:
    import importlib.util

    try:
        spec = importlib.util.find_spec("wespeaker")
    except ValueError:
        spec = None
    if spec and spec.submodule_search_locations:
        return list(spec.submodule_search_locations)
    for p in sys.path:
        candidate = os.path.join(p, "wespeaker")
        if os.path.isdir(candidate):
            return [candidate]
    raise ImportError("wespeaker package not found in sys.path")


def _prepare_wav_16k(
    audio_path: str,
    out_path: str,
    normalize_peak: bool = False,
    preprocessing_profile: str = "minimal",
) -> None:
    import torchaudio
    import torchaudio.functional as F
    from pydub import AudioSegment

    waveform, sr = torchaudio.load(audio_path)
    if waveform.size(0) > 1:
        waveform = waveform.mean(dim=0, keepdim=True)
    if sr != 16000:
        waveform = F.resample(waveform, sr, 16000)
    if preprocessing_profile == "telephony":
        try:
            waveform = F.highpass_biquad(waveform, 16000, 300.0)
        except Exception:
            pass
    y = waveform.squeeze(0).numpy()
    if normalize_peak and y.size:
        peak = np.abs(y).max()
        if peak > 1e-10:
            y = y * (0.9 / peak)
    y_int16 = (np.clip(y, -1.0, 1.0) * 32767).astype(np.int16)
    raw = y_int16.tobytes()
    seg = AudioSegment(data=raw, sample_width=2, frame_rate=16000, channels=1)
    seg.export(out_path, format="wav")


class WeSpeakerDiarizationService:
    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="WeSpeakerDiarization",
            level=config.LOG_LEVEL,
            context="WeSpeaker",
        )
        self.max_speakers = int(getattr(config, "DIARIZATION_MAX_SPEAKERS", 6))
        self.window_secs = float(getattr(config, "WESPEAKER_WINDOW_SECS", 1.0))
        self.shift_secs = float(getattr(config, "WESPEAKER_SHIFT_SECS", 0.5))
        self.min_subseg_sec = float(getattr(config, "WESPEAKER_MIN_SUBSEG_SEC", 0.3))
        self.batch_size = int(getattr(config, "WESPEAKER_BATCH_SIZE", 32))
        self.clustering_type = getattr(config, "WESPEAKER_CLUSTERING", "agglomerative")

        self._ws_model = None
        self._vad_model = None
        self._read_audio_fn = None
        self._get_speech_ts_fn = None
        self._init_model()

    def _resolve_device(self) -> str:
        device = getattr(self.config, "WESPEAKER_DEVICE", "auto")
        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        return device

    def _init_model(self) -> None:
        import platform
        import sys
        import types

        import yaml

        arch = platform.machine().lower()
        is_arm64 = "aarch64" in arch or "arm64" in arch

        model_name = getattr(self.config, "WESPEAKER_MODEL", "english")
        device = self._resolve_device()

        self.logger.info(
            "Загрузка WeSpeaker модели: %s, device=%s, arm64=%s",
            model_name,
            device,
            is_arm64,
        )

        model_dir = self._ensure_model_downloaded(model_name)

        with open(os.path.join(model_dir, "config.yaml")) as f:
            cfg = yaml.safe_load(f)

        model_arch = cfg.get("model", "ResNet221")
        model_args = cfg.get("model_args", {})

        self._init_wespeaker_imports(is_arm64)

        from wespeaker.models.speaker_model import get_speaker_model
        from wespeaker.utils.checkpoint import load_checkpoint

        model_fn = get_speaker_model(model_arch)
        model = model_fn(**model_args)
        load_checkpoint(model, os.path.join(model_dir, "avg_model.pt"))
        model.eval()
        model.to(torch.device(device))

        self._ws_model = model
        self._embed_dim = model_args.get("embed_dim", 256)

        self._init_vad()

        self.logger.info(
            "WeSpeaker модель загружена: %s (%s), device=%s, clustering=%s, window=%.2fs, shift=%.2fs",
            model_name,
            model_arch,
            device,
            self.clustering_type,
            self.window_secs,
            self.shift_secs,
        )

    @staticmethod
    def _init_wespeaker_imports(is_arm64: bool) -> None:
        import sys
        import types

        ws_mock = sys.modules.get("wespeaker")
        package_paths = _find_wespeaker_package_path()

        if ws_mock is None:
            ws_mock = types.ModuleType("wespeaker")
            sys.modules["wespeaker"] = ws_mock

        ws_mock.__path__ = package_paths
        ws_mock.__package__ = "wespeaker"

        spec = ModuleSpec(name="wespeaker", loader=None, is_package=True)
        spec.submodule_search_locations = list(package_paths)
        ws_mock.__spec__ = spec

    def _ensure_model_downloaded(self, model_name: str) -> str:
        base_path = getattr(self.config, "MODEL_PATH", "./models")
        model_dir = os.path.join(base_path, "wespeaker", model_name)
        if not os.path.exists(model_dir):
            os.makedirs(model_dir, exist_ok=True)

        if set(["avg_model.pt", "config.yaml"]).issubset(set(os.listdir(model_dir))):
            return model_dir

        self.logger.info("Скачивание модели WeSpeaker '%s' (~80MB)...", model_name)

        import requests
        import tarfile

        assets = {
            "chinese": "cnceleb_resnet34.tar.gz",
            "english": "voxceleb_resnet221_LM.tar.gz",
            "campplus": "campplus_cn_common_200k.tar.gz",
            "eres2net": "eres2net_cn_commom_200k.tar.gz",
            "vblinkp": "voxblink2_samresnet34.zip",
            "vblinkf": "voxblink2_samresnet34_ft.zip",
        }
        model_file = assets.get(model_name)
        if not model_file:
            raise ValueError(
                f"Неизвестная модель WeSpeaker: '{model_name}'. "
                f"Доступные: {list(assets.keys())}"
            )

        response = requests.get(
            "https://modelscope.cn/api/v1/datasets/wenet/wespeaker_pretrained_models/oss/tree"
        )
        model_info = next(
            data for data in response.json()["Data"] if data["Key"] == model_file
        )
        model_url = model_info["Url"]

        archive_path = os.path.join(model_dir, model_file)
        self.logger.info("Скачивание из %s ...", model_url[:80])
        import urllib.request

        urllib.request.urlretrieve(model_url, archive_path)

        if model_file.endswith(".tar.gz"):
            with tarfile.open(archive_path) as f:
                for member in f:
                    if "/" not in member.name:
                        continue
                    name = os.path.basename(member.name)
                    fileobj = f.extractfile(member)
                    if fileobj:
                        with open(os.path.join(model_dir, name), "wb") as writer:
                            writer.write(fileobj.read())

        self.logger.info("Модель скачана и распакована: %s", model_dir)
        return model_dir

    def _init_vad(self) -> None:
        from silero_vad import load_silero_vad, read_audio, get_speech_timestamps

        try:
            self._vad_model = load_silero_vad(onnx=True)
        except Exception:
            self._vad_model = load_silero_vad(onnx=False)
        self._read_audio_fn = read_audio
        self._get_speech_ts_fn = get_speech_timestamps

    def diarize(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        normalize_peak = getattr(self.config, "DIARIZATION_NORMALIZE_PEAK", False)
        preprocessing_profile = getattr(self.config, "PREPROCESSING_PROFILE", "minimal")

        already_prepared = _is_already_16k_mono_wav_fast(audio_path)
        tmp_path: Optional[str] = None

        try:
            if already_prepared:
                tmp_path = audio_path
                self.logger.info("WeSpeaker: fast-path — WAV уже 16kHz mono 16-bit")
            else:
                tmp_path = tempfile.mktemp(suffix=".wav")
                _prepare_wav_16k(
                    audio_path,
                    tmp_path,
                    normalize_peak,
                    preprocessing_profile=preprocessing_profile,
                )
                self.logger.info("WeSpeaker: WAV подготовлен (16kHz mono)")

            vad_segments = self._perform_vad(tmp_path)
            if not vad_segments:
                self.logger.warn("WeSpeaker: VAD не обнаружил речь")
                return []
            self.logger.info("WeSpeaker: VAD segments=%d", len(vad_segments))

            subsegments = self._generate_subsegments(vad_segments)
            if not subsegments:
                self.logger.warn("WeSpeaker: нет подсегментов после нарезки")
                return []
            self.logger.info("WeSpeaker: subsegments=%d", len(subsegments))

            import time

            t0 = time.perf_counter()
            embeddings = self._extract_embeddings(tmp_path, subsegments)
            emb_time = time.perf_counter() - t0
            if embeddings is None or len(embeddings) == 0:
                self.logger.warn("WeSpeaker: не удалось извлечь эмбеддинги")
                return []
            self.logger.info(
                "WeSpeaker: embeddings shape=%s, extraction_time=%.2fs (%.1f emb/s)",
                embeddings.shape,
                emb_time,
                len(embeddings) / emb_time if emb_time > 0 else 0,
            )

            target_speakers = (
                int(num_speakers or 2) if speaker_mode == "fixed_2" else None
            )
            if target_speakers is None and max_speakers:
                target_speakers = int(max_speakers)

            labels = self._cluster_embeddings(
                embeddings,
                num_speakers=target_speakers,
                max_speakers=int(max_speakers or self.max_speakers),
            )

            segments = self._labels_to_segments(labels, subsegments)
            segments = self._merge_consecutive(segments)

            n_speakers = len(set(s["speaker"] for s in segments))
            self.logger.info(
                "WeSpeaker: кластеризация завершена, segments=%d, speakers=%d",
                len(segments),
                n_speakers,
            )

            label_map: Dict[str, int] = {}
            next_id = 1
            result: List[Dict[str, Any]] = []
            for seg in segments:
                raw_label = str(seg.get("speaker", "SPEAKER_01"))
                if raw_label not in label_map:
                    label_map[raw_label] = next_id
                    next_id += 1
                speaker_id = label_map[raw_label]
                result.append(
                    {
                        "start": round(float(seg["start"]), 3),
                        "end": round(float(seg["end"]), 3),
                        "speaker_id": speaker_id,
                        "speaker": f"SPEAKER {speaker_id}",
                    }
                )
            return sorted(result, key=lambda x: x["start"])
        finally:
            if tmp_path and not already_prepared and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass

    def _perform_vad(self, wav_path: str) -> List[Tuple[float, float]]:
        vad_threshold = float(getattr(self.config, "DIARIZATION_VAD_THRESHOLD", 0.52))
        min_silence_ms = int(
            getattr(self.config, "DIARIZATION_VAD_MIN_SILENCE_MS", 120)
        )
        min_speech_ms = int(getattr(self.config, "DIARIZATION_VAD_MIN_SPEECH_MS", 250))

        wav = self._read_audio_fn(wav_path)
        speech_timestamps = self._get_speech_ts_fn(
            wav,
            self._vad_model,
            threshold=vad_threshold,
            min_speech_duration_ms=min_speech_ms,
            min_silence_duration_ms=min_silence_ms,
            return_seconds=False,
        )

        segments: List[Tuple[float, float]] = []
        sr = 16000
        for ts in speech_timestamps:
            start_sec = float(ts["start"]) / sr
            end_sec = float(ts["end"]) / sr
            segments.append((start_sec, end_sec))
        return segments

    def _generate_subsegments(
        self, vad_segments: List[Tuple[float, float]]
    ) -> List[Tuple[float, float, int]]:
        window = self.window_secs
        shift = self.shift_secs

        subsegments: List[Tuple[float, float, int]] = []
        for vad_idx, (start, end) in enumerate(vad_segments):
            pos = start
            while pos + window < end:
                subsegments.append((pos, pos + window, vad_idx))
                pos += shift
            if pos < end:
                sub_start = min(end - window, pos)
                if end - sub_start >= 0.2:
                    subsegments.append((sub_start, end, vad_idx))

        return subsegments

    def _extract_embeddings(
        self,
        wav_path: str,
        subsegments: List[Tuple[float, float, int]],
    ) -> Optional[np.ndarray]:
        import torchaudio

        device = torch.device(self._resolve_device())

        waveform, sr = torchaudio.load(wav_path)
        if sr != 16000:
            waveform = torchaudio.functional.resample(waveform, sr, 16000)
            sr = 16000
        waveform = waveform.squeeze(0)
        if waveform.dtype != torch.float32:
            waveform = waveform.float()

        feature_tensors: List[torch.Tensor] = []
        valid_indices: List[int] = []

        for i, (seg_start, seg_end, _vad_idx) in enumerate(subsegments):
            s = int(seg_start * sr)
            e = int(seg_end * sr)
            audio_chunk = waveform[s:e]
            if audio_chunk.size(0) < 400:
                continue

            fbank = torchaudio.compliance.kaldi.fbank(
                audio_chunk.unsqueeze(0),
                num_mel_bins=80,
                frame_length=25,
                frame_shift=10,
                sample_frequency=sr,
            )
            if fbank.size(0) < 2:
                continue
            fbank = fbank - fbank.mean(dim=0, keepdim=True)

            feature_tensors.append(fbank)
            valid_indices.append(i)

        if not feature_tensors:
            return None

        self.logger.info(
            "WeSpeaker: извлечение эмбеддингов: %d chunks, batch_size=%d, device=%s (может быть медленно на CPU)",
            len(feature_tensors),
            self.batch_size,
            device,
        )

        all_embeddings: List[np.ndarray] = []
        total_batches = (len(feature_tensors) + self.batch_size - 1) // self.batch_size
        for batch_idx, batch_start in enumerate(
            range(0, len(feature_tensors), self.batch_size)
        ):
            batch = feature_tensors[batch_start : batch_start + self.batch_size]
            max_len = max(t.size(0) for t in batch)

            padded = []
            for t in batch:
                pad_amt = max_len - t.size(0)
                if pad_amt > 0:
                    t = torch.nn.functional.pad(
                        t.unsqueeze(0), (0, 0, 0, pad_amt), "constant", 0.0
                    )
                else:
                    t = t.unsqueeze(0)
                padded.append(t)

            batch_tensor = torch.cat(padded, 0).to(device)
            with torch.no_grad():
                out = self._ws_model(batch_tensor)
                if isinstance(out, tuple):
                    embs = out[-1].cpu().numpy()
                else:
                    embs = out.cpu().numpy()

            for j in range(len(batch)):
                all_embeddings.append(embs[j])

            if (
                batch_idx == 0
                or (batch_idx + 1) % 5 == 0
                or batch_idx + 1 == total_batches
            ):
                self.logger.info(
                    "WeSpeaker: embeddings batch %d/%d (%d chunks processed)",
                    batch_idx + 1,
                    total_batches,
                    min(batch_start + self.batch_size, len(feature_tensors)),
                )

        result = np.stack(all_embeddings)
        norms = np.linalg.norm(result, axis=1, keepdims=True)
        norms = np.clip(norms, 1e-8, None)
        result = result / norms
        return result

    def _cluster_embeddings(
        self,
        embeddings: np.ndarray,
        num_speakers: Optional[int] = None,
        max_speakers: int = 6,
    ) -> np.ndarray:
        if self.clustering_type == "spectral":
            return self._cluster_spectral(embeddings, num_speakers, max_speakers)
        return self._cluster_agglomerative(embeddings, num_speakers, max_speakers)

    def _cluster_agglomerative(
        self,
        embeddings: np.ndarray,
        num_speakers: Optional[int],
        max_speakers: int,
    ) -> np.ndarray:
        from sklearn.cluster import AgglomerativeClustering
        from sklearn.metrics.pairwise import cosine_similarity

        n = embeddings.shape[0]
        if n < 2:
            return np.zeros(n, dtype=int)

        sim_matrix = cosine_similarity(embeddings)
        distance_matrix = 1.0 - sim_matrix
        distance_matrix = np.clip(distance_matrix, 0, 2)

        fixed_k = num_speakers and num_speakers > 0
        if fixed_k:
            k = num_speakers
        else:
            k = self._estimate_num_speakers(sim_matrix, max_speakers)

        k = max(2, min(k, n))

        clustering = AgglomerativeClustering(
            n_clusters=k,
            metric="precomputed",
            linkage="complete",
        )
        labels = clustering.fit_predict(distance_matrix)

        unique, counts = np.unique(labels, return_counts=True)
        self.logger.info(
            "WeSpeaker: кластеры до фильтра: %s",
            dict(zip([f"c{u}" for u in unique], counts.tolist())),
        )

        if not fixed_k:
            labels = self._median_filter_labels(labels)

        return labels.astype(int)

    def _cluster_spectral(
        self,
        embeddings: np.ndarray,
        num_speakers: Optional[int],
        max_speakers: int,
    ) -> np.ndarray:
        from sklearn.cluster import SpectralClustering

        n = embeddings.shape[0]
        if n < 2:
            return np.zeros(n, dtype=int)

        fixed_k = num_speakers and num_speakers > 0
        if fixed_k:
            k = num_speakers
        else:
            from sklearn.metrics.pairwise import cosine_similarity

            sim = cosine_similarity(embeddings)
            k = self._estimate_num_speakers(sim, max_speakers)

        k = max(2, min(k, n))

        clustering = SpectralClustering(
            n_clusters=k,
            affinity="cosine",
            random_state=42,
            assign_labels="kmeans",
        )
        labels = clustering.fit_predict(embeddings)

        if not fixed_k:
            labels = self._median_filter_labels(labels)

        return labels.astype(int)

    @staticmethod
    def _median_filter_labels(labels: np.ndarray) -> np.ndarray:
        try:
            from scipy.signal import medfilt

            if len(labels) < 3:
                return labels
            kernel = min(5, len(labels))
            if kernel % 2 == 0:
                kernel -= 1
            if kernel >= 3:
                labels = medfilt(labels, kernel_size=kernel)
        except ImportError:
            pass
        return labels

    @staticmethod
    def _estimate_num_speakers(
        sim_matrix: np.ndarray,
        max_speakers: int,
    ) -> int:
        n = sim_matrix.shape[0]
        if n < 2:
            return 2

        laplacian = np.diag(sim_matrix.sum(axis=1)) - sim_matrix
        try:
            eigvals = np.linalg.eigvalsh(laplacian)
            max_k = min(max_speakers, n - 1, len(eigvals) - 1)
            if max_k < 2:
                return 2
            gaps = np.diff(eigvals[: max_k + 1])
            k = int(np.argmax(gaps)) + 1
            return max(2, min(k, max_speakers))
        except Exception:
            return 2

    def _labels_to_segments(
        self,
        labels: np.ndarray,
        subsegments: List[Tuple[float, float, int]],
    ) -> List[Dict[str, Any]]:
        if len(labels) == 0:
            return []

        segments: List[Dict[str, Any]] = []
        current_label = int(labels[0])
        seg_start = subsegments[0][0]
        seg_end = subsegments[0][1]
        current_vad = subsegments[0][2]

        for i in range(1, len(labels)):
            label = int(labels[i])
            pos_start, pos_end, vad_idx = subsegments[i]

            if vad_idx != current_vad or label != current_label:
                if seg_end - seg_start >= 0.15:
                    segments.append(
                        {
                            "speaker": f"SPEAKER_{current_label + 1:02d}",
                            "start": round(seg_start, 3),
                            "end": round(seg_end, 3),
                        }
                    )
                seg_start = pos_start
                current_label = label
                current_vad = vad_idx

            seg_end = pos_end

        if seg_end - seg_start >= 0.15:
            segments.append(
                {
                    "speaker": f"SPEAKER_{current_label + 1:02d}",
                    "start": round(seg_start, 3),
                    "end": round(seg_end, 3),
                }
            )

        return segments

    def _merge_consecutive(
        self, segments: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if not segments:
            return segments

        merge_gap_sec = float(getattr(self.config, "DIARIZATION_MERGE_GAP_SEC", 0.3))
        min_seg_sec = float(getattr(self.config, "DIARIZATION_MIN_SEGMENT_SEC", 0.3))

        merged: List[Dict[str, Any]] = []
        current = dict(segments[0])

        for seg in segments[1:]:
            if (
                current["speaker"] == seg["speaker"]
                and seg["start"] - current["end"] <= merge_gap_sec
            ):
                current["end"] = seg["end"]
            else:
                merged.append(current)
                current = dict(seg)
        merged.append(current)

        i = 0
        while i < len(merged):
            seg = merged[i]
            if seg["end"] - seg["start"] < min_seg_sec:
                if i > 0 and i < len(merged) - 1:
                    prev_seg = merged[i - 1]
                    next_seg = merged[i + 1]
                    if prev_seg["speaker"] == next_seg["speaker"]:
                        prev_seg["end"] = next_seg["end"]
                        merged.pop(i + 1)
                merged.pop(i)
            else:
                i += 1

        if not merged:
            return merged

        speaker_times: Dict[str, float] = {}
        for s in merged:
            sp = s["speaker"]
            speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])

        sorted_spks = sorted(speaker_times.items(), key=lambda x: x[1], reverse=True)
        label_map = {
            old: f"SPEAKER_{i + 1:02d}" for i, (old, _) in enumerate(sorted_spks)
        }
        for s in merged:
            s["speaker"] = label_map[s["speaker"]]

        return merged
