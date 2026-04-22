from __future__ import annotations

import os
import platform
import sys
import tempfile
import threading
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
from pydub import AudioSegment
from sklearn.metrics.pairwise import cosine_similarity

from config.config import Config
from logger import NestLogger
from services.audio_utils import _is_already_16k_mono_wav_fast


def _load_audio_pydub(audio_path: str) -> AudioSegment:
    """Загрузка через pydub (как сейчас)."""
    return AudioSegment.from_file(audio_path)


def _prepare_wav_mono_pydub(
    audio_path: str, out_path: str, normalize_peak: bool = False
) -> None:
    """Конвертация в 16 kHz mono 16-bit WAV через pydub."""
    audio = _load_audio_pydub(audio_path)
    audio = audio.set_frame_rate(16000).set_channels(1).set_sample_width(2)
    if normalize_peak and len(audio):
        peak = audio.max
        if peak and peak > 0:
            # пиковая нормализация к ~-1 dB (цель 0.9 от полной шкалы)
            target = 0.9 * (2**15 - 1)
            import math

            gain_db = 20 * math.log10(target / peak)
            audio = audio.apply_gain(gain_db)
    audio.export(out_path, format="wav")


def _prepare_wav_mono_librosa(
    audio_path: str, out_path: str, normalize_peak: bool = False
) -> None:
    """Конвертация в 16 kHz mono 16-bit WAV через torchaudio (качественный ресэмплинг).
    Название сохранено для совместимости."""
    try:
        import torchaudio
        import torchaudio.functional as F
        import torch
    except ImportError:
        _prepare_wav_mono_pydub(audio_path, out_path, normalize_peak)
        return

    waveform, sr = torchaudio.load(audio_path)  # [channels, time]
    if waveform.size(0) > 1:
        waveform = waveform.mean(dim=0, keepdim=True)

    if sr != 16000:
        # Качественный ресэмплинг
        waveform = F.resample(waveform, sr, 16000)

    # Телефония 8kHz часто имеет сильный фоновый низкочастотный шум и DC-смещение.
    # Фильтрация 300Hz - 3400Hz (типичная полоса пропускания телефона) помогает ECAPA-TDNN
    # лучше различать голоса, убирая неинформативный шум, который доминирует в эмбеддингах.
    try:
        waveform = F.highpass_biquad(waveform, 16000, 300.0)
        # waveform = F.lowpass_biquad(waveform, 16000, 3400.0) - не всегда полезно, лучше только highpass
    except Exception:
        pass

    y = waveform.squeeze(0).numpy()
    if normalize_peak and y.size:
        peak = np.abs(y).max()
        if peak > 1e-10:
            y = y * (0.9 / peak)

    y_int16 = (np.clip(y, -1.0, 1.0) * 32767).astype(np.int16)
    # Экспорт через pydub, чтобы WAV был совместим с senko (как в pydub-сценарии)
    raw = y_int16.tobytes()
    seg = AudioSegment(data=raw, sample_width=2, frame_rate=16000, channels=1)
    seg.export(out_path, format="wav")


class SpeakerDiarizationService:
    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="SpeakerDiarizationService",
            level=config.LOG_LEVEL,
            context="Diarization",
        )
        self.max_speakers = int(getattr(config, "DIARIZATION_MAX_SPEAKERS", 6))
        self.backend = getattr(config, "DIARIZATION_BACKEND", "senko").strip().lower()
        self.senko_diarizer = None
        self.wespeaker_service = None
        self._init_backend()

    def diarize(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        if self.backend == "wespeaker":
            return self._diarize_wespeaker(
                audio_path=audio_path,
                speaker_mode=speaker_mode,
                num_speakers=num_speakers,
                max_speakers=max_speakers,
            )
        return self._diarize_senko(
            audio_path=audio_path,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
        )

    def _diarize_wespeaker(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        raw_segments = self.wespeaker_service.diarize(
            audio_path=audio_path,
            speaker_mode=speaker_mode,
            num_speakers=num_speakers,
            max_speakers=max_speakers,
        )
        if not raw_segments:
            return []

        label_map: Dict[str, int] = {}
        next_id = 1
        segments: List[Dict[str, Any]] = []
        for seg in raw_segments:
            raw_label = str(seg.get("speaker", "SPEAKER_01"))
            if raw_label not in label_map:
                label_map[raw_label] = next_id
                next_id += 1
            speaker_id = label_map[raw_label]
            segments.append(
                {
                    "start": round(float(seg.get("start", 0.0)), 3),
                    "end": round(float(seg.get("end", 0.0)), 3),
                    "speaker_id": speaker_id,
                    "speaker": f"SPEAKER {speaker_id}",
                }
            )

        if speaker_mode == "fixed_2":
            target = int(num_speakers or 2)
            segments = self._collapse_to_n_speakers(segments, target)
        elif max_speakers:
            segments = self._collapse_to_n_speakers(segments, int(max_speakers))

        return sorted(segments, key=lambda x: x["start"])

    def _init_backend(self) -> None:
        if self.backend == "wespeaker":
            self._init_wespeaker()
        else:
            self._init_senko()

    def _diarize_senko(
        self,
        audio_path: str,
        speaker_mode: str = "fixed_2",
        num_speakers: Optional[int] = None,
        max_speakers: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        use_librosa = getattr(self.config, "DIARIZATION_RESAMPLE", False)
        normalize_peak = getattr(self.config, "DIARIZATION_NORMALIZE_PEAK", False)
        stereo_split = getattr(self.config, "DIARIZATION_STEREO_SPLIT", False) and (
            int(num_speakers or 2) == 2
        )

        audio_seg = _load_audio_pydub(audio_path)
        is_stereo = audio_seg.channels >= 2
        if stereo_split and is_stereo:
            return self._diarize_stereo_split(audio_path, use_librosa, normalize_peak)

        already_prepared = _is_already_16k_mono_wav_fast(audio_path)

        tmp_path: Optional[str] = None
        try:
            if already_prepared:
                tmp_path = audio_path
                self.logger.info(
                    "Diarization: fast-path — WAV уже 16kHz mono 16-bit, повторная конвертация пропущена"
                )
            else:
                tmp_path = tempfile.mktemp(suffix=".wav")
                if use_librosa:
                    _prepare_wav_mono_librosa(audio_path, tmp_path, normalize_peak)
                    self.logger.info(
                        "Diarization: WAV подготовлен через librosa (resample soxr_hq)"
                    )
                else:
                    _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)
                if normalize_peak and not use_librosa:
                    self.logger.info(
                        "Diarization: применена пиковая нормализация (pydub)"
                    )

            use_accurate = getattr(self.config, "DIARIZATION_ACCURATE", False)
            if use_accurate:
                self.logger.info(
                    "Diarization: accurate=True (shorter subsegments, better for similar voices)"
                )

            target_speakers = (
                int(num_speakers or 2) if speaker_mode == "fixed_2" else None
            )
            # Принудительно задаем точное количество спикеров для спектральной кластеризации,
            # чтобы алгоритм не делал 1 спикера при плохом (телефонном) качестве звука.
            if target_speakers and hasattr(self.senko_diarizer, "spectral_cluster"):
                try:
                    self.senko_diarizer.spectral_cluster.cluster.k = target_speakers
                    self.logger.info(
                        "Diarization: forced oracle_num=%s for SpectralCluster",
                        target_speakers,
                    )
                except Exception as e:
                    self.logger.warn("Failed to force oracle_num: %s", e)

            diarization_result = None
            try:
                diarization_result = self.senko_diarizer.diarize(
                    tmp_path,
                    accurate=use_accurate,
                    generate_colors=False,
                )
            except Exception as e:
                err_str = str(e)
                if use_librosa and (
                    "get_call_template" in err_str or "function" in err_str
                ):
                    self.logger.warn(
                        "Diarization: senko ошибка при WAV из librosa (%s), повтор через pydub",
                        err_str[:80],
                    )
                    _prepare_wav_mono_pydub(audio_path, tmp_path, normalize_peak)
                    try:
                        diarization_result = self.senko_diarizer.diarize(
                            tmp_path,
                            accurate=use_accurate,
                            generate_colors=False,
                        )
                    except Exception:
                        raise e
                else:
                    raise
            if diarization_result is None:
                diarization_result = {}
            merged_segments = (diarization_result or {}).get("merged_segments") or []
            raw_segments_senko = (diarization_result or {}).get("raw_segments") or []

            raw_speakers = (diarization_result or {}).get("raw_speakers_detected")
            merged_speakers = (diarization_result or {}).get("merged_speakers_detected")
            n_merged = len(merged_segments)
            if n_merged == 0:
                self.logger.warn(
                    "Senko diarize returned empty merged_segments (raw_speakers_detected=%s, merged_speakers_detected=%s)",
                    raw_speakers,
                    merged_speakers,
                )
            else:
                self.logger.info(
                    "Senko diarize: raw_speakers_detected=%s, merged_speakers_detected=%s, len(merged_segments)=%s",
                    raw_speakers,
                    merged_speakers,
                    n_merged,
                )

            centroids = (diarization_result or {}).get("speaker_centroids") or {}
            vad_segments_raw = (diarization_result or {}).get("vad") or []

            target_speakers = (
                int(num_speakers or 2)
                if speaker_mode == "fixed_2"
                else (int(max_speakers or 0) or 999)
            )
            use_raw = (raw_speakers or 0) >= target_speakers and len(
                raw_segments_senko
            ) > 0
            segments_source = raw_segments_senko if use_raw else merged_segments
            if use_raw:
                self.logger.info(
                    "Using raw_segments (raw_speakers=%s, merged_speakers=%s) to preserve speaker boundaries",
                    raw_speakers,
                    merged_speakers,
                )

            refine_enabled = getattr(self.config, "DIARIZATION_REFINE_ENABLED", False)
            if (
                refine_enabled
                and centroids
                and len(segments_source) > 0
                and tmp_path
                and os.path.exists(tmp_path)
            ):
                if self._is_unbalanced(segments_source, threshold=2.5):
                    self.logger.info(
                        "Unbalanced speakers detected, trying fine-grained re-clustering..."
                    )
                    try:
                        reclustered = self._full_fine_recluster(
                            tmp_path, vad_segments_raw, target_speakers
                        )
                        if reclustered and self._is_more_balanced(
                            reclustered, segments_source
                        ):
                            self.logger.info(
                                "Re-clustering accepted: %d segments (improved balance)",
                                len(reclustered),
                            )
                            segments_source = reclustered
                            centroids = {}
                        elif reclustered:
                            self.logger.info(
                                "Re-clustering produced %d segments but not better, using refinement",
                                len(reclustered),
                            )
                    except Exception as e:
                        self.logger.warn("Fine-grained re-clustering failed: %s", e)
                    try:
                        reclustered = self._full_fine_recluster(
                            tmp_path, vad_segments_raw, target_speakers
                        )
                        if reclustered and not self._is_unbalanced(
                            reclustered, threshold=2.5
                        ):
                            self.logger.info(
                                "Re-clustering OK: %d segments (balanced)",
                                len(reclustered),
                            )
                            segments_source = reclustered
                            centroids = {}
                        else:
                            self.logger.info(
                                "Re-clustering still unbalanced, falling back to refinement"
                            )
                    except Exception as e:
                        self.logger.warn("Fine-grained re-clustering failed: %s", e)

                if centroids and len(segments_source) > 0:
                    try:
                        segments_source = self._refine_speaker_boundaries(
                            segments_source, centroids, tmp_path, vad_segments_raw
                        )
                    except Exception as e:
                        self.logger.warn(
                            "Refinement failed, using base segments: %s", e
                        )
        finally:
            if tmp_path and not already_prepared and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass

        if not segments_source:
            return []

        label_map: Dict[str, int] = {}
        next_id = 1
        segments: List[Dict[str, Any]] = []
        for seg in segments_source:
            raw_label = str(seg.get("speaker", "SPEAKER_01"))
            if raw_label not in label_map:
                label_map[raw_label] = next_id
                next_id += 1
            speaker_id = label_map[raw_label]
            segments.append(
                {
                    "start": round(float(seg.get("start", 0.0)), 3),
                    "end": round(float(seg.get("end", 0.0)), 3),
                    "speaker_id": speaker_id,
                    "speaker": f"SPEAKER {speaker_id}",
                }
            )

        if speaker_mode == "fixed_2":
            target = int(num_speakers or 2)
            segments = self._collapse_to_n_speakers(segments, target)
        elif max_speakers:
            segments = self._collapse_to_n_speakers(segments, int(max_speakers))

        return sorted(segments, key=lambda x: x["start"])

    def _diarize_stereo_split(
        self, audio_path: str, use_librosa: bool, normalize_peak: bool
    ) -> List[Dict[str, Any]]:
        """Стерео: левый канал = спикер 1, правый = спикер 2. Запускаем senko на каждом канале отдельно и объединяем сегменты."""
        audio = _load_audio_pydub(audio_path)
        if audio.channels < 2:
            return []
        left = audio.split_to_mono()[0]
        right = audio.split_to_mono()[1]
        left_path = tempfile.mktemp(suffix="_L.wav")
        right_path = tempfile.mktemp(suffix="_R.wav")
        try:
            left = left.set_frame_rate(16000).set_sample_width(2)
            right = right.set_frame_rate(16000).set_sample_width(2)
            left.export(left_path, format="wav")
            right.export(right_path, format="wav")

            self.logger.info("Diarization: режим stereo split (L=спикер 1, R=спикер 2)")
            res_l = self.senko_diarizer.diarize(
                left_path, accurate=False, generate_colors=False
            )
            res_r = self.senko_diarizer.diarize(
                right_path, accurate=False, generate_colors=False
            )
            segs_l = (res_l or {}).get("merged_segments") or []
            segs_r = (res_r or {}).get("merged_segments") or []

            segments: List[Dict[str, Any]] = []
            for s in segs_l:
                segments.append(
                    {
                        "start": round(float(s.get("start", 0)), 3),
                        "end": round(float(s.get("end", 0)), 3),
                        "speaker_id": 1,
                        "speaker": "SPEAKER 1",
                    }
                )
            for s in segs_r:
                segments.append(
                    {
                        "start": round(float(s.get("start", 0)), 3),
                        "end": round(float(s.get("end", 0)), 3),
                        "speaker_id": 2,
                        "speaker": "SPEAKER 2",
                    }
                )
            return sorted(segments, key=lambda x: x["start"])
        finally:
            for p in (left_path, right_path):
                if p and os.path.exists(p):
                    try:
                        os.remove(p)
                    except Exception:
                        pass

    def _refine_speaker_boundaries(
        self,
        segments: List[Dict[str, Any]],
        centroids: Dict[str, np.ndarray],
        wav_path: str,
        vad_segments: List[Tuple[float, float]],
    ) -> List[Dict[str, Any]]:
        refine_threshold = float(
            getattr(self.config, "DIARIZATION_REFINE_THRESHOLD_SEC", 2.5)
        )
        window_sec = float(getattr(self.config, "DIARIZATION_REFINE_WINDOW_SEC", 0.75))
        shift_sec = float(getattr(self.config, "DIARIZATION_REFINE_SHIFT_SEC", 0.25))
        min_subseg = float(
            getattr(self.config, "DIARIZATION_REFINE_MIN_SUBSEG_SEC", 0.4)
        )

        long_segments = [
            s for s in segments if (s["end"] - s["start"]) > refine_threshold
        ]
        if not long_segments or len(centroids) < 2:
            return segments

        try:
            import torchaudio
        except ImportError:
            self.logger.warn("Refinement: torchaudio not available, skipping")
            return segments

        centroid_labels = sorted(centroids.keys())
        centroid_matrix = np.stack([centroids[k] for k in centroid_labels])

        device = next(self.senko_diarizer.embeddings_model.parameters()).device
        model = self.senko_diarizer.embeddings_model

        waveform, sr = torchaudio.load(wav_path)
        if sr != 16000:
            waveform = torchaudio.functional.resample(waveform, sr, 16000)
            sr = 16000
        waveform = waveform.squeeze(0)
        if waveform.dtype != torch.float32:
            waveform = waveform.float()

        vad_boundaries: List[float] = []
        for vs, ve in vad_segments:
            if vs > 0.01:
                vad_boundaries.append(vs)
            vad_boundaries.append(ve)
        vad_boundaries.sort()

        window_samples = int(window_sec * sr)
        shift_samples = int(shift_sec * sr)

        all_windows: List[Tuple[int, int, int]] = []
        for seg_idx, seg in enumerate(segments):
            duration = seg["end"] - seg["start"]
            if duration <= refine_threshold:
                continue
            start_sample = int(seg["start"] * sr)
            end_sample = int(seg["end"] * sr)
            pos = start_sample
            while pos + 400 < end_sample:
                win_end = min(pos + window_samples, end_sample)
                all_windows.append((seg_idx, pos, win_end))
                pos += shift_samples

        if not all_windows:
            return segments

        embeddings_map: Dict[int, List[np.ndarray]] = {}
        positions_map: Dict[int, List[Tuple[float, float]]] = {}

        BATCH_SIZE = 64
        for batch_start in range(0, len(all_windows), BATCH_SIZE):
            batch = all_windows[batch_start : batch_start + BATCH_SIZE]
            feature_tensors = []
            batch_info: List[Tuple[int, Tuple[float, float]]] = []

            for seg_idx, pos, win_end in batch:
                audio_chunk = waveform[pos:win_end]
                if audio_chunk.size(0) < 400:
                    continue

                fbank = torchaudio.compliance.kaldi.fbank(
                    audio_chunk.unsqueeze(0),
                    num_mel_bins=80,
                    frame_length=25,
                    frame_shift=10,
                    sample_frequency=sr,
                )
                if fbank.size(0) == 0:
                    continue
                if fbank.size(0) > 1:
                    fbank = fbank - fbank.mean(dim=0, keepdim=True)
                else:
                    continue
                feature_tensors.append(fbank)
                batch_info.append((seg_idx, (pos / sr, win_end / sr)))

            if not feature_tensors:
                continue

            max_len = max(t.size(0) for t in feature_tensors)
            padded = []
            for t in feature_tensors:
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
                batch_embs = model(batch_tensor).cpu().numpy()

            for i, (seg_idx, position) in enumerate(batch_info):
                embeddings_map.setdefault(seg_idx, []).append(batch_embs[i])
                positions_map.setdefault(seg_idx, []).append(position)

        refined: List[Dict[str, Any]] = []
        refined_count = 0
        new_boundaries_total = 0

        for seg_idx, seg in enumerate(segments):
            duration = seg["end"] - seg["start"]
            if duration <= refine_threshold:
                refined.append(seg)
                continue

            embs = embeddings_map.get(seg_idx)
            positions = positions_map.get(seg_idx)
            if not embs or len(embs) < 3:
                refined.append(seg)
                continue

            emb_matrix = np.stack(embs)
            sims = cosine_similarity(emb_matrix, centroid_matrix)
            labels = np.argmax(sims, axis=1)

            try:
                from scipy.signal import medfilt

                kernel = min(5, len(labels))
                if kernel % 2 == 0:
                    kernel -= 1
                if kernel >= 3 and kernel <= len(labels):
                    labels = medfilt(labels, kernel_size=kernel)
            except ImportError:
                pass

            changes: List[Tuple[float, int]] = []
            for i in range(1, len(labels)):
                if labels[i] != labels[i - 1]:
                    change_t = (positions[i - 1][1] + positions[i][0]) / 2
                    changes.append((change_t, int(labels[i])))

            if not changes:
                refined.append(seg)
                continue

            sub_segs: List[Dict[str, Any]] = []
            prev_time = seg["start"]
            prev_label = int(labels[0])

            for change_t, new_label in changes:
                if change_t - prev_time < min_subseg:
                    continue
                sub_segs.append(
                    {
                        "start": round(prev_time, 3),
                        "end": round(change_t, 3),
                        "speaker": centroid_labels[prev_label],
                    }
                )
                prev_time = change_t
                prev_label = new_label

            if seg["end"] - prev_time >= min_subseg:
                sub_segs.append(
                    {
                        "start": round(prev_time, 3),
                        "end": round(seg["end"], 3),
                        "speaker": centroid_labels[prev_label],
                    }
                )
            else:
                if sub_segs:
                    sub_segs[-1]["end"] = round(seg["end"], 3)

            if len(sub_segs) >= 2:
                merged_sub: List[Dict[str, Any]] = [sub_segs[0]]
                for ss in sub_segs[1:]:
                    if (
                        merged_sub[-1]["speaker"] == ss["speaker"]
                        and ss["start"] - merged_sub[-1]["end"] < 0.05
                    ):
                        merged_sub[-1]["end"] = ss["end"]
                    else:
                        merged_sub.append(ss)
                sub_segs = merged_sub

            if len(sub_segs) < 2:
                refined.append(seg)
                continue

            new_boundaries_total += len(sub_segs) - 1
            refined_count += 1
            refined.extend(sub_segs)

        if refined_count > 0:
            self.logger.info(
                "Refinement: %d long segments split, %d new speaker boundaries detected",
                refined_count,
                new_boundaries_total,
            )
        return sorted(refined, key=lambda x: x["start"])

    def _is_unbalanced(
        self, segments: List[Dict[str, Any]], threshold: float = 3.0
    ) -> bool:
        if not segments:
            return False
        speaker_times: Dict[str, float] = {}
        for s in segments:
            sp = str(s.get("speaker", ""))
            speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
        times = sorted(speaker_times.values(), reverse=True)
        if len(times) < 2 or times[1] < 0.01:
            return True
        return (times[0] / times[1]) > threshold

    def _is_more_balanced(
        self,
        new_segments: List[Dict[str, Any]],
        old_segments: List[Dict[str, Any]],
    ) -> bool:
        if not new_segments or not old_segments:
            return False

        def _ratio(segs: List[Dict[str, Any]]) -> float:
            speaker_times: Dict[str, float] = {}
            for s in segs:
                sp = str(s.get("speaker", ""))
                speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
            times = sorted(speaker_times.values(), reverse=True)
            if len(times) < 2 or times[1] < 0.01:
                return 999.0
            return times[0] / times[1]

        new_ratio = _ratio(new_segments)
        old_ratio = _ratio(old_segments)
        min_segs = min(
            len(set(s.get("speaker", "") for s in new_segments)),
            len(set(s.get("speaker", "") for s in old_segments)),
        )
        return new_ratio < old_ratio * 0.85 and min_segs >= 2

    def _full_fine_recluster(
        self,
        wav_path: str,
        vad_segments: List[Tuple[float, float]],
        num_speakers: int,
    ) -> Optional[List[Dict[str, Any]]]:
        try:
            import torchaudio
            from sklearn.cluster import SpectralClustering
            from sklearn.preprocessing import normalize
            from scipy.signal import medfilt
        except ImportError:
            return None

        waveform, sr = torchaudio.load(wav_path)
        if sr != 16000:
            waveform = torchaudio.functional.resample(waveform, sr, 16000)
            sr = 16000
        waveform = waveform.squeeze(0)
        if waveform.dtype != torch.float32:
            waveform = waveform.float()

        device = next(self.senko_diarizer.embeddings_model.parameters()).device
        model = self.senko_diarizer.embeddings_model

        window_sec = 0.75
        shift_sec = 0.25
        window_samples = int(window_sec * sr)
        shift_samples = int(shift_sec * sr)

        BATCH_SIZE = 64
        all_embeddings: List[np.ndarray] = []
        all_positions: List[Tuple[float, float, int]] = []
        batch_fbank: List[torch.Tensor] = []
        batch_info: List[Tuple[float, float, int]] = []

        for vad_idx, (vad_start, vad_end) in enumerate(vad_segments):
            start_sample = int(vad_start * sr)
            end_sample = int(vad_end * sr)
            pos = start_sample
            while pos + 400 < end_sample:
                win_end = min(pos + window_samples, end_sample)
                audio_chunk = waveform[pos:win_end]
                if audio_chunk.size(0) < 400:
                    pos += shift_samples
                    continue

                fbank = torchaudio.compliance.kaldi.fbank(
                    audio_chunk.unsqueeze(0),
                    num_mel_bins=80,
                    frame_length=25,
                    frame_shift=10,
                    sample_frequency=sr,
                )
                if fbank.size(0) < 2:
                    pos += shift_samples
                    continue
                fbank = fbank - fbank.mean(dim=0, keepdim=True)

                batch_fbank.append(fbank)
                batch_info.append((pos / sr, win_end / sr, vad_idx))

                if len(batch_fbank) >= BATCH_SIZE:
                    self._flush_embedding_batch(
                        batch_fbank,
                        batch_info,
                        model,
                        device,
                        all_embeddings,
                        all_positions,
                    )
                    batch_fbank = []
                    batch_info = []

                pos += shift_samples

        if batch_fbank:
            self._flush_embedding_batch(
                batch_fbank,
                batch_info,
                model,
                device,
                all_embeddings,
                all_positions,
            )

        if len(all_embeddings) < 20:
            return None

        emb_matrix = np.stack(all_embeddings)
        n_speakers = min(num_speakers, len(set(range(num_speakers))))

        clustering = SpectralClustering(
            n_clusters=n_speakers,
            affinity="cosine",
            random_state=42,
            assign_labels="kmeans",
        )
        labels = clustering.fit_predict(emb_matrix)

        kernel = min(7, len(labels))
        if kernel % 2 == 0:
            kernel -= 1
        if kernel >= 3:
            labels = medfilt(labels, kernel_size=kernel)

        segments: List[Dict[str, Any]] = []
        current_label = int(labels[0])
        seg_start = all_positions[0][0]
        seg_end = all_positions[0][1]
        current_vad = all_positions[0][2]

        for i in range(1, len(labels)):
            pos_start, pos_end, vad_idx = all_positions[i]
            label = int(labels[i])

            if vad_idx != current_vad or label != current_label:
                if seg_end - seg_start >= 0.4:
                    segments.append(
                        {
                            "start": round(seg_start, 3),
                            "end": round(seg_end, 3),
                            "speaker": f"SPEAKER_{current_label + 1:02d}",
                        }
                    )
                seg_start = pos_start
                current_label = label
                current_vad = vad_idx

            seg_end = pos_end

        if seg_end - seg_start >= 0.4:
            segments.append(
                {
                    "start": round(seg_start, 3),
                    "end": round(seg_end, 3),
                    "speaker": f"SPEAKER_{current_label + 1:02d}",
                }
            )

        if len(segments) >= 2:
            merged: List[Dict[str, Any]] = [segments[0]]
            for s in segments[1:]:
                if (
                    merged[-1]["speaker"] == s["speaker"]
                    and s["start"] - merged[-1]["end"] < 0.05
                ):
                    merged[-1]["end"] = s["end"]
                else:
                    merged.append(s)
            segments = merged

        speaker_times: Dict[str, float] = {}
        for s in segments:
            sp = s["speaker"]
            speaker_times[sp] = speaker_times.get(sp, 0) + (s["end"] - s["start"])
        sorted_spks = sorted(speaker_times.items(), key=lambda x: x[1], reverse=True)
        label_map = {
            old: f"SPEAKER_{i + 1:02d}" for i, (old, _) in enumerate(sorted_spks)
        }
        for s in segments:
            s["speaker"] = label_map[s["speaker"]]

        return segments

    @staticmethod
    def _flush_embedding_batch(
        batch_fbank: List[torch.Tensor],
        batch_info: List[Tuple[float, float, int]],
        model: torch.nn.Module,
        device: torch.device,
        out_embeddings: List[np.ndarray],
        out_positions: List[Tuple[float, float, int]],
    ) -> None:
        max_len = max(t.size(0) for t in batch_fbank)
        padded = []
        for t in batch_fbank:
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
            embs = model(batch_tensor).cpu().numpy()
        for i, info in enumerate(batch_info):
            out_embeddings.append(embs[i])
            out_positions.append(info)

    def assign_speakers_to_asr_segments(
        self,
        asr_segments: List[Dict[str, Any]],
        diarization_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        if not asr_segments:
            return []
        if not diarization_segments:
            result = []
            for s in asr_segments:
                text = (s.get("text") or "").strip()
                if not text:
                    continue
                result.append(
                    {
                        "start": s["start"],
                        "end": s["end"],
                        "text": text,
                        "speaker_id": 1,
                        "speaker": "SPEAKER 1",
                    }
                )
            return result

        mapped: List[Dict[str, Any]] = []
        for asr_seg in asr_segments:
            text = (asr_seg.get("text") or "").strip()
            if not text:
                continue
            start = float(asr_seg["start"])
            end = float(asr_seg["end"])
            pieces = self._split_asr_segment_by_diarization(
                start, end, text, diarization_segments
            )
            for piece in pieces:
                mapped.append(
                    {
                        "start": round(piece["start"], 3),
                        "end": round(piece["end"], 3),
                        "text": piece["text"],
                        "speaker_id": piece["speaker_id"],
                        "speaker": f"SPEAKER {piece['speaker_id']}",
                    }
                )
        return mapped

    def _split_asr_segment_by_diarization(
        self,
        start: float,
        end: float,
        text: str,
        diarization_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """Boundary-aware assignment: split ASR segment at diarization turn boundaries."""
        turn_boundaries = self._find_turn_boundaries(start, end, diarization_segments)
        if len(turn_boundaries) <= 1:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]

        pieces: List[Dict[str, Any]] = []
        for i, (t_start, t_end, speaker_id) in enumerate(turn_boundaries):
            if t_start >= end or t_end <= start:
                continue
            p_start = max(t_start, start)
            p_end = min(t_end, end)
            if p_end <= p_start:
                continue
            overlap_ratio = (p_end - p_start) / (end - start)
            text_len = len(text)
            char_count = max(1, round(overlap_ratio * text_len))
            words = text.split()
            if not words:
                continue
            total_words = len(words)
            if char_count >= text_len:
                piece_text = text
            else:
                chars_so_far = 0
                selected_words = []
                for w in words:
                    cw = len(w) + (1 if chars_so_far > 0 else 0)
                    if chars_so_far + cw <= char_count:
                        selected_words.append(w)
                        chars_so_far += cw
                    else:
                        break
                piece_text = " ".join(selected_words) if selected_words else ""
            if not piece_text.strip():
                continue
            pieces.append(
                {
                    "start": p_start,
                    "end": p_end,
                    "text": piece_text,
                    "speaker_id": speaker_id,
                }
            )

        if not pieces:
            speaker = self._speaker_by_overlap(start, end, diarization_segments)
            return [{"start": start, "end": end, "text": text, "speaker_id": speaker}]
        return pieces

    def _find_turn_boundaries(
        self,
        start: float,
        end: float,
        diarization_segments: List[Dict[str, Any]],
    ) -> List[Tuple[float, float, int]]:
        """Collect all unique turn boundaries within [start, end] with speaker info."""
        boundary_set: List[Tuple[float, int]] = []
        for seg in diarization_segments:
            seg_start = float(seg["start"])
            seg_end = float(seg["end"])
            sid = int(seg.get("speaker_id", 1))
            if seg_end <= start or seg_start >= end:
                continue
            boundary_set.append((seg_start, sid))
            boundary_set.append((seg_end, sid))

        if not boundary_set:
            return [(start, end, 1)]

        unique_times: List[float] = []
        seen: set = set()
        for t, _ in boundary_set:
            if t not in seen:
                unique_times.append(t)
                seen.add(t)

        unique_times.sort()
        turns: List[Tuple[float, float, int]] = []
        for i in range(len(unique_times) - 1):
            t0 = unique_times[i]
            t1 = unique_times[i + 1]
            speaker = self._speaker_by_overlap(t0, t1, diarization_segments)
            turns.append((t0, t1, speaker))

        if len(unique_times) == 1:
            turns.append(
                (start, end, self._speaker_by_overlap(start, end, diarization_segments))
            )

        return turns

    def normalize_segments_for_transcript(
        self,
        segments: List[Dict[str, Any]],
        min_turn_ms: Optional[int] = None,
        merge_gap_ms: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Softer merge than senko merged_segments: preserves speaker change boundaries."""
        if min_turn_ms is None:
            min_turn_ms = int(
                getattr(self.config, "DIARIZATION_WORKER_MIN_TURN_MS", 300)
            )
        if merge_gap_ms is None:
            merge_gap_ms = int(
                getattr(self.config, "DIARIZATION_WORKER_MERGE_GAP_MS", 500)
            )
        if not segments:
            return []
        sorted_segs = sorted(segments, key=lambda x: x["start"])
        merged: List[Dict[str, Any]] = []
        current: Dict[str, Any] = {
            "start": sorted_segs[0]["start"],
            "end": sorted_segs[0]["end"],
            "speaker_id": sorted_segs[0]["speaker_id"],
        }
        for seg in sorted_segs[1:]:
            gap = seg["start"] - current["end"]
            same_speaker = seg["speaker_id"] == current["speaker_id"]
            seg_len = seg["end"] - seg["start"]
            if (
                same_speaker
                and gap * 1000 <= merge_gap_ms
                and seg_len * 1000 >= min_turn_ms
            ):
                current["end"] = seg["end"]
            elif not same_speaker and seg_len * 1000 < min_turn_ms:
                current["end"] = seg["end"]
            else:
                merged.append(current)
                current = {
                    "start": seg["start"],
                    "end": seg["end"],
                    "speaker_id": seg["speaker_id"],
                }
        merged.append(current)
        return merged

    def build_output_variants(
        self,
        assigned_segments: List[Dict[str, Any]],
        raw_text: str,
        normalized_text: str,
    ) -> Dict[str, Any]:
        speaker_lines: List[str] = []
        speaker_ts_lines: List[str] = []
        prev_speaker: Optional[str] = None
        for seg in assigned_segments:
            speaker = seg.get("speaker", "SPEAKER 1")
            text = seg.get("text") or ""
            if speaker == prev_speaker and speaker_lines:
                speaker_lines[-1] = speaker_lines[-1] + " " + text
                speaker_ts_lines[-1] = speaker_ts_lines[-1] + " " + text
            else:
                speaker_lines.append(f"{speaker}: {text}")
                speaker_ts_lines.append(
                    f"[{self._fmt_ts(seg['start'])} - {self._fmt_ts(seg['end'])}] {speaker}: {text}"
                )
            prev_speaker = speaker

        return {
            "raw_text": raw_text or "",
            "normalized_text": normalized_text or "",
            "speaker_text": "\n".join(speaker_lines).strip(),
            "speaker_text_with_timestamps": "\n".join(speaker_ts_lines).strip(),
            "segments": assigned_segments,
            "variants": {
                "raw": raw_text or "",
                "normalized": normalized_text or "",
                "speaker_plain": "\n".join(speaker_lines).strip(),
                "speaker_timestamps": "\n".join(speaker_ts_lines).strip(),
                "segments_json": assigned_segments,
            },
        }

    def _speaker_by_overlap(
        self,
        start: float,
        end: float,
        diarization_segments: List[Dict[str, Any]],
    ) -> int:
        best_speaker = 1
        best_overlap = -1.0
        for seg in diarization_segments:
            ov = max(0.0, min(end, seg["end"]) - max(start, seg["start"]))
            if ov > best_overlap:
                best_overlap = ov
                best_speaker = int(seg.get("speaker_id", 1))
        return best_speaker

    @staticmethod
    def _fmt_ts(seconds: float) -> str:
        total_ms = int(round(seconds * 1000))
        mins = total_ms // 60000
        secs = (total_ms % 60000) // 1000
        ms = total_ms % 1000
        return f"{mins:02d}:{secs:02d}.{ms:03d}"

    @staticmethod
    def build_output_variants_fallback(
        asr_segments: List[Dict[str, Any]],
        raw_text: str,
        normalized_text: str,
    ) -> Dict[str, Any]:
        """Формирует output_variants при падении диаризации (все сегменты -> SPEAKER 1)."""
        assigned = []
        for s in asr_segments:
            text = (s.get("text") or "").strip()
            if not text:
                continue
            assigned.append(
                {
                    "start": s["start"],
                    "end": s["end"],
                    "text": text,
                    "speaker_id": 1,
                    "speaker": "SPEAKER 1",
                }
            )
        speaker_lines: List[str] = []
        speaker_ts_lines: List[str] = []
        prev_speaker: Optional[str] = None
        for seg in assigned:
            sp = seg["speaker"]
            text = seg.get("text") or ""
            if sp == prev_speaker and speaker_lines:
                speaker_lines[-1] = speaker_lines[-1] + " " + text
                speaker_ts_lines[-1] = speaker_ts_lines[-1] + " " + text
            else:
                speaker_lines.append(f"{sp}: {text}")
                speaker_ts_lines.append(
                    f"[{SpeakerDiarizationService._fmt_ts(seg['start'])} - {SpeakerDiarizationService._fmt_ts(seg['end'])}] {sp}: {text}"
                )
            prev_speaker = sp
        return {
            "raw_text": raw_text or "",
            "normalized_text": normalized_text or "",
            "speaker_text": "\n".join(speaker_lines).strip(),
            "speaker_text_with_timestamps": "\n".join(speaker_ts_lines).strip(),
            "segments": assigned,
            "variants": {
                "raw": raw_text or "",
                "normalized": normalized_text or "",
                "speaker_plain": "\n".join(speaker_lines).strip(),
                "speaker_timestamps": "\n".join(speaker_ts_lines).strip(),
                "segments_json": assigned,
            },
        }

    def _collapse_to_n_speakers(
        self, segments: List[Dict[str, Any]], target_speakers: int
    ) -> List[Dict[str, Any]]:
        if not segments:
            return []
        if target_speakers <= 0:
            return segments
        totals: Dict[int, float] = {}
        for s in segments:
            sid = int(s["speaker_id"])
            totals[sid] = totals.get(sid, 0.0) + max(
                0.0, float(s["end"]) - float(s["start"])
            )
        top = sorted(totals.items(), key=lambda x: x[1], reverse=True)[:target_speakers]
        if len(top) <= 1:
            return segments
        main_ids = {speaker_id for speaker_id, _ in top}
        remap = {speaker_id: idx + 1 for idx, (speaker_id, _) in enumerate(top)}
        fallback = top[0][0]
        collapsed: List[Dict[str, Any]] = []
        for s in segments:
            sid = int(s["speaker_id"])
            final_sid = sid if sid in main_ids else fallback
            mapped = remap.get(final_sid, 1)
            collapsed.append(
                {
                    "start": s["start"],
                    "end": s["end"],
                    "speaker_id": mapped,
                    "speaker": f"SPEAKER {mapped}",
                }
            )
        return collapsed

    @staticmethod
    def _auto_numba_jit_guard() -> bool:
        """На ARM64 numba/llvmlite падает — выставляем NUMBA_DISABLE_JIT до импорта senko."""
        arch = platform.machine().lower()
        is_arm64 = "aarch64" in arch or "arm64" in arch
        if is_arm64 and os.environ.get("NUMBA_DISABLE_JIT") != "1":
            os.environ["NUMBA_DISABLE_JIT"] = "1"
        return is_arm64

    def _patch_senko_params(self) -> None:
        """Monkey-patch параметры VAD и слияния сегментов в senko для лучшего разделения спикеров."""
        vad_threshold = float(getattr(self.config, "DIARIZATION_VAD_THRESHOLD", 0.45))
        vad_min_silence_ms = int(
            getattr(self.config, "DIARIZATION_VAD_MIN_SILENCE_MS", 50)
        )
        vad_min_speech_ms = int(
            getattr(self.config, "DIARIZATION_VAD_MIN_SPEECH_MS", 150)
        )
        merge_gap_sec = float(getattr(self.config, "DIARIZATION_MERGE_GAP_SEC", 1.5))
        min_segment_sec = float(
            getattr(self.config, "DIARIZATION_MIN_SEGMENT_SEC", 0.3)
        )

        diarizer = self.senko_diarizer

        original_perform_vad = diarizer._perform_vad

        def patched_perform_vad(wav_path):
            if diarizer.vad_model_type != "silero":
                return original_perform_vad(wav_path)
            diarizer._set_torch_num_threads(1)
            wav = diarizer.read_audio_silero(wav_path)
            speech_timestamps = diarizer.get_speech_timestamps_silero(
                wav,
                diarizer.vad_model_silero,
                threshold=vad_threshold,
                min_speech_duration_ms=vad_min_speech_ms,
                min_silence_duration_ms=vad_min_silence_ms,
                return_seconds=False,
            )
            sample_rate = 16000
            segments = []
            for ts in speech_timestamps:
                start_sec = float(ts["start"]) / sample_rate
                end_sec = float(ts["end"]) / sample_rate
                segments.append((start_sec, end_sec))
            diarizer._set_torch_num_threads()
            return segments

        diarizer._perform_vad = patched_perform_vad

        def patched_merge_segments(segments):
            merged_segments = []
            current_segment = None
            for segment in segments:
                if current_segment is None:
                    current_segment = dict(segment)
                else:
                    if (
                        current_segment["speaker"] == segment["speaker"]
                        and segment["start"] - current_segment["end"] <= merge_gap_sec
                    ):
                        current_segment["end"] = segment["end"]
                    else:
                        merged_segments.append(current_segment)
                        current_segment = dict(segment)
            if current_segment is not None:
                merged_segments.append(current_segment)

            i = 0
            while i < len(merged_segments):
                segment = merged_segments[i]
                if segment["end"] - segment["start"] <= min_segment_sec:
                    if i > 0 and i < len(merged_segments) - 1:
                        prev_segment = merged_segments[i - 1]
                        next_segment = merged_segments[i + 1]
                        if prev_segment["speaker"] == next_segment["speaker"]:
                            prev_segment["end"] = next_segment["end"]
                            merged_segments.pop(i + 1)
                    merged_segments.pop(i)
                else:
                    i += 1

            return merged_segments

        diarizer._merge_segments = patched_merge_segments

        self.logger.info(
            "Senko patched: vad_threshold=%.2f, min_silence=%dms, min_speech=%dms, merge_gap=%.1fs, min_seg=%.2fs",
            vad_threshold,
            vad_min_silence_ms,
            vad_min_speech_ms,
            merge_gap_sec,
            min_segment_sec,
        )

    def _init_wespeaker(self) -> None:
        from services.wespeaker_diarization import WeSpeakerDiarizationService

        self.wespeaker_service = WeSpeakerDiarizationService(self.config)
        self.logger.info(
            "Инициализирован WeSpeaker backend (model=%s, clustering=%s)",
            getattr(self.config, "WESPEAKER_MODEL", "english"),
            getattr(self.config, "WESPEAKER_CLUSTERING", "agglomerative"),
        )

    def _init_senko(self) -> None:
        is_arm64 = self._auto_numba_jit_guard()
        device = getattr(self.config, "DIARIZATION_DEVICE", "auto")
        if device == "auto" and not torch.cuda.is_available():
            device = "cpu"
        vad_param = "silero"
        warmup_param = not is_arm64
        senko_ver = "?"
        try:
            # Monkey-patch silero_vad чтобы senko использовал ONNX вместо сломанного TorchScript
            try:
                import silero_vad

                _orig_load = silero_vad.load_silero_vad
                silero_vad.load_silero_vad = lambda onnx=False, opset_version=16: (
                    _orig_load(onnx=True, opset_version=opset_version)
                )
                self.logger.info("Diarization: patched silero_vad to force ONNX mode")
            except Exception:
                pass

            import senko

            senko_ver = getattr(senko, "__version__", "?")
            diarizer_kw: Dict[str, Any] = {
                "device": device,
                "vad": vad_param,
                "warmup": warmup_param,
                "quiet": True,
            }
            mer_cos = getattr(self.config, "DIARIZATION_MER_COS", 0.9)
            if mer_cos is not None and 0 < mer_cos <= 1:
                diarizer_kw["mer_cos"] = mer_cos
                self.logger.info(
                    "Senko Diarizer: mer_cos=%.3f (reduce over-merging)", mer_cos
                )
            self.senko_diarizer = senko.Diarizer(**diarizer_kw)

            self._patch_senko_params()
        except Exception as e:
            arch = platform.machine().lower()
            hint = ""
            if "aarch64" in arch or "arm64" in arch:
                hint = " На ARM64 попробуйте TORCH_VARIANT=cpu при установке (./scripts/install_local.sh)."
            self.logger.error(
                "Senko init failed: arch=%r platform=%r torch=%r senko=%r device=%r: %s.%s",
                platform.machine(),
                sys.platform,
                torch.__version__,
                senko_ver,
                device,
                e,
                hint,
                exc_info=True,
            )
            raise RuntimeError(
                f"Ошибка инициализации senko ({e}).{hint} "
                "Проверка: python scripts/smoke_senko.py"
            ) from e
        self.logger.info(
            "Инициализирован senko diarization (arch=%s, device=%s, vad=%s, warmup=%s)",
            platform.machine(),
            device,
            vad_param,
            warmup_param,
        )
