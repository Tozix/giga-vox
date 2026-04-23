from __future__ import annotations

import re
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

    OPERATOR_GREETING_PATTERNS = [
        r"(?:добр(?:ый|ое|ая)\s*(?:день|утро|вечер))",
        r"(?:здравствуйте)",
        r"(?:приветствую)",
        r"(?:компания\s+\w+)",
        r"(?:меня\s+зовут)",
        r"(?:мой\s+имя\s+)",
        r"(?:чем\s+могу\s+помочь)",
        r"(?:чем\s+помочь)",
        r"(?:как\s+могу\s+помочь)",
        r"(?:справочная)",
        r"(?:поддержк[аи])",
        r"(?:колл-?центр)",
        r"(?:служба\s+)",
    ]

    OPERATOR_SCRIPT_PATTERNS = [
        r"(?:я\s+представлюсь)",
        r"(?:позвольте\s+уточнить)",
        r"(?:могу\s+ли\s+я\s+уточнить)",
        r"(?:уточните\s+пожалуйста)",
        r"(?:одну?\s+минут)",
        r"(?:секундочку)",
        r"(?:минуточку)",
        r"(?:останьтесь\s+на\s+линии)",
        r"(?:пожалуйста\s+подождите)",
        r"(?:я\s+вас\s+слушаю)",
        r"(?:сейчас\s+проверю)",
        r"(?:проверяю\s+)",
        r"(?:посмотрю\s+)",
        r"(?:оформл(?:я|ю|яем|ена?|ено))",
        r"(?:вам\s+предоставить)",
        r"(?:есть\s+ли\s+у\s+вас)",
        r"(?:назовите\s+)",
        r"(?:продиктуйте\s+)",
        r"(?:ваш\s+номер)",
        r"(?:номер\s+договор)",
    ]

    OPERATOR_CLOSING_PATTERNS = [
        r"(?:что-?то\s+ещё)",
        r"(?:чем-?то\s+ещё\s+помочь)",
        r"(?:ещё\s+вопросы)",
        r"(?:всего\s+доброго)",
        r"(?:хорошего\s+дня)",
        r"(?:до\s+свидания)",
        r"(?:обращайтесь)",
        r"(?:спасибо\s+за\s+звонок)",
        r"(?:благодарим\s+за)",
    ]

    CLIENT_PATTERNS = [
        r"(?:я\s+хочу\s+)",
        r"(?:мне\s+нужно\s+)",
        r"(?:у\s+меня\s+проблем)",
        r"(?:помогите\s+)",
        r"(?:не\s+работает?\s+)",
        r"(?:не\s+могу\s+)",
        r"(?:куда\s+(?:мне\s+)?обратить)",
        r"(?:как\s+мне\s+)",
        r"(?:подскажите\s+)",
        r"(?:я\s+звон[ию]\s+по\s+поводу)",
    ]

    OPENING_CLIENT_PATTERNS = {
        "алло",
        "да",
        "угу",
        "ага",
        "слушаю",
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
        self._op_greeting_re = re.compile(
            "|".join(self.OPERATOR_GREETING_PATTERNS), re.IGNORECASE
        )
        self._op_script_re = re.compile(
            "|".join(self.OPERATOR_SCRIPT_PATTERNS), re.IGNORECASE
        )
        self._op_closing_re = re.compile(
            "|".join(self.OPERATOR_CLOSING_PATTERNS), re.IGNORECASE
        )
        self._client_re = re.compile("|".join(self.CLIENT_PATTERNS), re.IGNORECASE)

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

    def refine_assigned_segments(
        self,
        assigned_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        if self.mode != "callcenter":
            return assigned_segments
        if len(assigned_segments) < 2:
            return assigned_segments
        return self._split_callcenter_mixed_turns(assigned_segments)

    @staticmethod
    def _split_text_into_sentence_chunks(text: str) -> List[str]:
        if not text:
            return []
        return [
            chunk.strip()
            for chunk in re.split(r"(?<=[.!?…])\s*", text.strip())
            if chunk and chunk.strip()
        ]

    @staticmethod
    def _normalize_opening_chunk(text: str) -> str:
        normalized = (text or "").strip().lower().replace("ё", "е")
        normalized = re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE)
        normalized = re.sub(r"\s+", " ", normalized).strip()
        return normalized

    def _is_short_opening_client_chunk(self, text: str) -> bool:
        normalized = self._normalize_opening_chunk(text)
        return normalized in self.OPENING_CLIENT_PATTERNS

    def _find_neighbor_speaker_id(
        self,
        segments: List[Dict[str, Any]],
        current_speaker_id: int,
    ) -> Optional[int]:
        for seg in segments[1:]:
            sid = int(seg.get("speaker_id", 1))
            if sid != current_speaker_id:
                return sid
        return None

    def _has_operator_cue(self, text: str) -> bool:
        if not text:
            return False
        return bool(
            self._op_greeting_re.search(text)
            or self._op_script_re.search(text)
            or self._op_closing_re.search(text)
        )

    def _estimate_operator_scores(
        self,
        assigned_segments: List[Dict[str, Any]],
    ) -> Dict[int, float]:
        texts: Dict[int, List[str]] = {}
        for seg in assigned_segments:
            sid = int(seg.get("speaker_id", 1))
            texts.setdefault(sid, []).append(str(seg.get("text", "")))
        return {
            sid: self._compute_lexical_score(" ".join(chunks), "operator")
            for sid, chunks in texts.items()
        }

    def _split_single_mixed_turn(
        self,
        segments: List[Dict[str, Any]],
        idx: int,
        operator_scores: Dict[int, float],
    ) -> List[Dict[str, Any]]:
        seg = segments[idx]
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", 0.0))
        if end <= start:
            return [seg]

        text = str(seg.get("text", "")).strip()
        chunks = self._split_text_into_sentence_chunks(text)
        if len(chunks) < 2:
            return [seg]

        first_chunk = chunks[0]
        rest_text = " ".join(chunks[1:]).strip()
        if not rest_text:
            return [seg]
        if not self._is_short_opening_client_chunk(first_chunk):
            return [seg]
        if not self._has_operator_cue(rest_text):
            return [seg]

        current_speaker_id = int(seg.get("speaker_id", 1))
        other_speaker_id = self._find_neighbor_speaker_id(
            segments[idx:],
            current_speaker_id,
        )
        if other_speaker_id is None:
            other_speaker_id = self._find_neighbor_speaker_id(
                list(reversed(segments[: idx + 1])),
                current_speaker_id,
            )
        if other_speaker_id is None:
            return [seg]

        current_score = operator_scores.get(current_speaker_id, 0.0)
        other_score = operator_scores.get(other_speaker_id, 0.0)
        if current_score >= other_score:
            client_sid = other_speaker_id
            operator_sid = current_speaker_id
        else:
            client_sid = current_speaker_id
            operator_sid = other_speaker_id

        total_duration = end - start
        first_words = max(1, len(first_chunk.split()))
        rest_words = max(1, len(rest_text.split()))
        split_duration = total_duration * (
            first_words / max(first_words + rest_words, 1)
        )
        split_duration = max(0.25, min(1.2, split_duration))
        split_point = min(end - 0.4, start + split_duration)
        if split_point <= start or split_point >= end:
            return [seg]

        self.logger.info(
            "Callcenter mixed-turn correction: split %.3f-%.3f into client=%d operator=%d",
            start,
            end,
            client_sid,
            operator_sid,
        )

        return [
            {
                "start": round(start, 3),
                "end": round(split_point, 3),
                "text": first_chunk,
                "speaker_id": client_sid,
                "speaker": f"SPEAKER {client_sid}",
            },
            {
                "start": round(split_point, 3),
                "end": round(end, 3),
                "text": rest_text,
                "speaker_id": operator_sid,
                "speaker": f"SPEAKER {operator_sid}",
            },
        ]

    def _split_callcenter_mixed_turns(
        self,
        assigned_segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        operator_scores = self._estimate_operator_scores(assigned_segments)
        corrected: List[Dict[str, Any]] = []
        for idx in range(len(assigned_segments)):
            corrected.extend(
                self._split_single_mixed_turn(
                    assigned_segments,
                    idx,
                    operator_scores,
                )
            )
        return corrected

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
                    "texts": [],
                }
            stats[sid]["total_duration"] += duration
            stats[sid]["turn_count"] += 1
            stats[sid]["word_count"] += word_count
            stats[sid]["durations"].append(duration)
            stats[sid]["text_total_chars"] += len(text)
            stats[sid]["texts"].append(text)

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

        heuristic_scores: Dict[str, float] = {}
        max_scores: Dict[str, float] = {}

        s1_avg = (
            statistics.median(s1_stats["durations"]) if s1_stats["durations"] else 0.0
        )
        s2_avg = (
            statistics.median(s2_stats["durations"]) if s2_stats["durations"] else 0.0
        )

        if s1_avg > s2_avg * 1.3:
            heuristic_scores["median_turn"] = 0.3
        elif s2_avg > s1_avg * 1.3:
            heuristic_scores["median_turn"] = -0.3
        else:
            heuristic_scores["median_turn"] = 0.0
        max_scores["median_turn"] = 0.3

        s1_word_density = s1_stats["word_count"] / max(s1_stats["total_duration"], 0.01)
        s2_word_density = s2_stats["word_count"] / max(s2_stats["total_duration"], 0.01)
        if s1_word_density > s2_word_density * 1.2:
            heuristic_scores["word_density"] = 0.2
        elif s2_word_density > s1_word_density * 1.2:
            heuristic_scores["word_density"] = -0.2
        else:
            heuristic_scores["word_density"] = 0.0
        max_scores["word_density"] = 0.2

        s1_short_turns = sum(1 for d in s1_stats["durations"] if d < 3.0)
        s2_short_turns = sum(1 for d in s2_stats["durations"] if d < 3.0)
        s1_short_ratio = s1_short_turns / max(s1_stats["turn_count"], 1)
        s2_short_ratio = s2_short_turns / max(s2_stats["turn_count"], 1)
        if s1_short_ratio < s2_short_ratio * 0.7:
            heuristic_scores["short_turn"] = 0.3
        elif s2_short_ratio < s1_short_ratio * 0.7:
            heuristic_scores["short_turn"] = -0.3
        else:
            heuristic_scores["short_turn"] = 0.0
        max_scores["short_turn"] = 0.3

        s1_texts = " ".join(s1_stats.get("texts", []))
        s2_texts = " ".join(s2_stats.get("texts", []))

        s1_lexical_score = self._compute_lexical_score(s1_texts, "operator")
        s2_lexical_score = self._compute_lexical_score(s2_texts, "operator")
        lexical_diff = s1_lexical_score - s2_lexical_score
        if lexical_diff > 0.1:
            heuristic_scores["lexical"] = min(0.3, lexical_diff * 0.5)
        elif lexical_diff < -0.1:
            heuristic_scores["lexical"] = max(-0.3, lexical_diff * 0.5)
        else:
            heuristic_scores["lexical"] = 0.0
        max_scores["lexical"] = 0.3

        s1_first_turn = True
        s2_first_turn = True
        s1_first_turn_text = ""
        s2_first_turn_text = ""
        for seg in sorted(segments, key=lambda x: float(x.get("start", 0.0))):
            sid = int(seg.get("speaker_id", 1))
            text = str(seg.get("text", ""))
            if sid == s1 and s1_first_turn:
                s1_first_turn_text = text
                s1_first_turn = False
            elif sid == s2 and s2_first_turn:
                s2_first_turn_text = text
                s2_first_turn = False
            if not s1_first_turn and not s2_first_turn:
                break

        s1_first_is_greeting = not s1_first_turn and bool(
            self._op_greeting_re.search(s1_first_turn_text)
        )
        s2_first_is_greeting = not s2_first_turn and bool(
            self._op_greeting_re.search(s2_first_turn_text)
        )
        if s1_first_is_greeting and not s2_first_is_greeting:
            heuristic_scores["turn_order"] = 0.25
        elif s2_first_is_greeting and not s1_first_is_greeting:
            heuristic_scores["turn_order"] = -0.25
        else:
            heuristic_scores["turn_order"] = 0.0
        max_scores["turn_order"] = 0.25

        s1_words = s1_stats["word_count"]
        s2_words = s2_stats["word_count"]
        s1_speech_rate = s1_words / max(s1_stats["total_duration"], 0.01)
        s2_speech_rate = s2_words / max(s2_stats["total_duration"], 0.01)
        if s1_speech_rate < s2_speech_rate * 0.85:
            heuristic_scores["speech_rate"] = 0.15
        elif s2_speech_rate < s1_speech_rate * 0.85:
            heuristic_scores["speech_rate"] = -0.15
        else:
            heuristic_scores["speech_rate"] = 0.0
        max_scores["speech_rate"] = 0.15

        operator_heuristic_score = sum(heuristic_scores.values())
        total_heuristics = sum(max_scores.values())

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

        confidence_breakdown = {
            "feature_scores": heuristic_scores,
            "feature_max": max_scores,
            "total_score": round(operator_heuristic_score, 4),
            "total_max": round(total_heuristics, 4),
        }

        for r in results:
            if r["role"] == "operator":
                r["confidence_breakdown"] = confidence_breakdown
            elif r["role"] == "unknown":
                r["confidence"] = 0.0

        return results

    def _compute_lexical_score(self, text: str, role: str) -> float:
        if not text:
            return 0.0
        text_lower = text.lower()
        score = 0.0
        total_weight = 0.0

        greeting_hits = len(self._op_greeting_re.findall(text_lower))
        score += greeting_hits * 0.3
        total_weight += 0.3

        script_hits = len(self._op_script_re.findall(text_lower))
        score += script_hits * 0.2
        total_weight += 0.2

        closing_hits = len(self._op_closing_re.findall(text_lower))
        score += closing_hits * 0.25
        total_weight += 0.25

        if role == "operator":
            return (
                min(1.0, score / max(total_weight, 1e-6)) if total_weight > 0 else 0.0
            )

        client_hits = len(self._client_re.findall(text_lower))
        client_score = client_hits * 0.25
        return min(1.0, client_score / max(0.25, 1e-6))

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
            entry: Dict[str, Any] = {
                "speaker_id": sid,
                "role": role,
                "confidence": round(role_confidence, 3),
                "source": source,
            }
            results.append(entry)
        return results
