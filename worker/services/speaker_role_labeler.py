from __future__ import annotations

import statistics
from typing import Any, Dict, List, Optional

from config.config import Config
from logger import NestLogger


class SpeakerRoleLabeler:
    MODES = ("none", "generic", "callcenter", "medical")

    ROLE_LABELS = {
        "generic": {1: "speaker_a", 2: "speaker_b"},
        "callcenter": {1: "operator", 2: "client"},
        "medical": {1: "doctor", 2: "patient"},
    }

    def __init__(self, config: Config):
        self.config = config
        self.logger = NestLogger(
            name="SpeakerRoleLabeler",
            level=config.LOG_LEVEL,
            context="RoleLabeler",
        )
        self.mode = str(getattr(config, "ROLE_LABELING_MODE", "none")).strip().lower()
        if self.mode not in self.MODES:
            self.mode = "none"
        self.min_confidence = float(
            getattr(config, "ROLE_LABELING_MIN_CONFIDENCE", 0.6)
        )

    def label_roles(
        self,
        assigned_segments: List[Dict[str, Any]],
        diarization_debug: Optional[Dict[str, Any]] = None,
    ) -> List[Dict[str, Any]]:
        if self.mode == "none":
            return []

        if not assigned_segments:
            return []

        speaker_stats = self._compute_speaker_stats(assigned_segments)
        if len(speaker_stats) < 2:
            self.logger.info(
                "Role labeling: только %d спикер(ов), роли не назначаются",
                len(speaker_stats),
            )
            return []

        if self.mode == "callcenter":
            roles = self._label_callcenter(assigned_segments, speaker_stats)
        elif self.mode == "medical":
            roles = self._label_medical(assigned_segments, speaker_stats)
        else:
            roles = self._label_generic(assigned_segments, speaker_stats)

        return roles

    def _compute_speaker_stats(
        self, segments: List[Dict[str, Any]]
    ) -> Dict[int, Dict[str, Any]]:
        stats: Dict[int, Dict[str, Any]] = {}
        for seg in segments:
            sid = int(seg.get("speaker_id", 1))
            duration = max(
                0.0,
                float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)),
            )
            text = str(seg.get("text", ""))
            word_count = len(text.split())

            if sid not in stats:
                stats[sid] = {
                    "total_duration": 0.0,
                    "turn_count": 0,
                    "word_count": 0,
                    "durations": [],
                    "text_total_chars": 0,
                }
            stats[sid]["total_duration"] += duration
            stats[sid]["turn_count"] += 1
            stats[sid]["word_count"] += word_count
            stats[sid]["durations"].append(duration)
            stats[sid]["text_total_chars"] += len(text)

        return stats

    def _label_generic(
        self,
        segments: List[Dict[str, Any]],
        speaker_stats: Dict[int, Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        sorted_speakers = sorted(
            speaker_stats.keys(),
            key=lambda sid: speaker_stats[sid]["total_duration"],
            reverse=True,
        )
        role_map = {}
        labels = self.ROLE_LABELS.get("generic", {})
        for idx, sid in enumerate(sorted_speakers):
            if idx < 26:
                role_map[sid] = labels.get(idx + 1, f"speaker_{chr(65 + idx)}")
            else:
                role_map[sid] = f"speaker_{idx + 1}"

        return self._build_role_results(segments, speaker_stats, role_map, "heuristic")

    def _label_callcenter(
        self,
        segments: List[Dict[str, Any]],
        speaker_stats: Dict[int, Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        sorted_speakers = sorted(
            speaker_stats.keys(),
            key=lambda sid: speaker_stats[sid]["total_duration"],
            reverse=True,
        )
        if len(sorted_speakers) < 2:
            return self._label_generic(segments, speaker_stats)

        s1, s2 = sorted_speakers[0], sorted_speakers[1]
        s1_stats = speaker_stats[s1]
        s2_stats = speaker_stats[s2]

        s1_avg = (
            statistics.median(s1_stats["durations"]) if s1_stats["durations"] else 0.0
        )
        s2_avg = (
            statistics.median(s2_stats["durations"]) if s2_stats["durations"] else 0.0
        )

        operator_heuristic_score = 0.0
        total_heuristics = 0.0

        if s1_avg > s2_avg * 1.3:
            operator_heuristic_score += 0.3
        elif s2_avg > s1_avg * 1.3:
            operator_heuristic_score -= 0.3
        total_heuristics += 0.3

        s1_word_density = s1_stats["word_count"] / max(s1_stats["total_duration"], 0.01)
        s2_word_density = s2_stats["word_count"] / max(s2_stats["total_duration"], 0.01)
        if s1_word_density > s2_word_density * 1.2:
            operator_heuristic_score += 0.2
        elif s2_word_density > s1_word_density * 1.2:
            operator_heuristic_score -= 0.2
        total_heuristics += 0.2

        s1_short_turns = sum(1 for d in s1_stats["durations"] if d < 3.0)
        s2_short_turns = sum(1 for d in s2_stats["durations"] if d < 3.0)
        s1_short_ratio = s1_short_turns / max(s1_stats["turn_count"], 1)
        s2_short_ratio = s2_short_turns / max(s2_stats["turn_count"], 1)
        if s1_short_ratio < s2_short_ratio * 0.7:
            operator_heuristic_score += 0.3
        elif s2_short_ratio < s1_short_ratio * 0.7:
            operator_heuristic_score -= 0.3
        total_heuristics += 0.3

        if operator_heuristic_score > 0:
            operator_sid = s1
            client_sid = s2
        elif operator_heuristic_score < 0:
            operator_sid = s2
            client_sid = s1
        else:
            operator_sid = s1
            client_sid = s2

        confidence = (
            min(1.0, abs(operator_heuristic_score) / max(total_heuristics, 0.01))
            if total_heuristics > 0
            else 0.4
        )
        source = "heuristic"

        role_map = {operator_sid: "operator", client_sid: "client"}
        for sid in sorted_speakers[2:]:
            role_map[sid] = "unknown"

        results = self._build_role_results(
            segments, speaker_stats, role_map, source, confidence
        )

        for r in results:
            if r["role"] == "unknown":
                r["confidence"] = 0.0

        return results

    def _label_medical(
        self,
        segments: List[Dict[str, Any]],
        speaker_stats: Dict[int, Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        sorted_speakers = sorted(
            speaker_stats.keys(),
            key=lambda sid: speaker_stats[sid]["total_duration"],
            reverse=True,
        )
        if len(sorted_speakers) < 2:
            return self._label_generic(segments, speaker_stats)

        role_map = {sorted_speakers[0]: "doctor", sorted_speakers[1]: "patient"}
        for sid in sorted_speakers[2:]:
            role_map[sid] = "unknown"

        return self._build_role_results(
            segments, speaker_stats, role_map, "heuristic", 0.5
        )

    def _build_role_results(
        self,
        segments: List[Dict[str, Any]],
        speaker_stats: Dict[int, Dict[str, Any]],
        role_map: Dict[int, str],
        source: str,
        confidence: float = 0.5,
    ) -> List[Dict[str, Any]]:
        results: List[Dict[str, Any]] = []
        for sid in sorted(speaker_stats.keys()):
            role = role_map.get(sid, "unknown")
            role_confidence = confidence if role != "unknown" else 0.0
            if role_confidence < self.min_confidence and role != "unknown":
                original_role = role
                role = "unknown"
                self.logger.info(
                    "Role labeling: speaker %d — низкая уверенность (%.2f < %.2f), роль '%s' -> 'unknown'",
                    sid,
                    role_confidence,
                    self.min_confidence,
                    original_role,
                )
            results.append(
                {
                    "speaker_id": sid,
                    "role": role,
                    "confidence": round(role_confidence, 3),
                    "source": source,
                }
            )
        return results
