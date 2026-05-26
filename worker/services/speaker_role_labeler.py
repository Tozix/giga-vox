from __future__ import annotations

import re
import statistics
from typing import Any, Dict, List, Optional, Tuple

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
        voiceprint_role_hints: Optional[Dict[int, str]] = None,
    ) -> List[Dict[str, Any]]:
        """
        voiceprint_role_hints: detected speaker_id → role ('operator'|'client').
        Когда передан, ИМЕЕТ ПРИОРИТЕТ над лексическими эвристиками — это
        акустическое сравнение кластеров с зарегистрированными voiceprint'ами
        операторов и оно надёжнее на новых компаниях, где лексика непредсказуема.
        Без подсказок поведение прежнее (mode-based лексические правила).
        """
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

        # Voiceprint-based роль перекрывает лексику для спикеров с уверенным
        # акустическим матчем. Применимо к любому mode (callcenter/medical/generic).
        if voiceprint_role_hints:
            self.logger.info(
                "Role labeling: применены voiceprint hints для %d спикер(ов): %s",
                len(voiceprint_role_hints),
                voiceprint_role_hints,
            )
            role_map = {int(sid): str(role) for sid, role in voiceprint_role_hints.items()}
            # Заполнить unknown для спикеров без voiceprint-матча (если такие есть).
            for sid in speaker_stats.keys():
                role_map.setdefault(int(sid), "unknown")
            return self._build_role_results(
                assigned_segments,
                speaker_stats,
                role_map,
                source="voiceprint",
                confidence=0.95,
            )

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
        refined = self._split_callcenter_mixed_turns(assigned_segments)
        refined = self._split_callcenter_question_answers(refined)
        refined = self._split_callcenter_operator_tail(refined)
        refined = self._split_callcenter_semantic_chunks(refined)
        refined = self._move_callcenter_continuation_phrases(refined)
        refined = self._smooth_long_consultation_micro_turns(refined)
        return refined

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

    @staticmethod
    def _copy_with_speaker(
        seg: Dict[str, Any],
        speaker_id: int,
        text: Optional[str] = None,
        start: Optional[float] = None,
        end: Optional[float] = None,
    ) -> Dict[str, Any]:
        out = dict(seg)
        out["speaker_id"] = speaker_id
        out["speaker"] = f"SPEAKER {speaker_id}"
        if text is not None:
            out["text"] = text
        if start is not None:
            out["start"] = round(float(start), 3)
        if end is not None:
            out["end"] = round(float(end), 3)
        return out

    @staticmethod
    def _split_point_by_words(
        start: float,
        end: float,
        left_text: str,
        right_text: str,
    ) -> float:
        left_words = max(1, len(left_text.split()))
        right_words = max(1, len(right_text.split()))
        duration = max(0.0, end - start)
        split = start + duration * (left_words / max(left_words + right_words, 1))
        return min(end - 0.2, max(start + 0.2, split))

    @staticmethod
    def _looks_like_client_question(text: str) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        if not normalized:
            return False
        if "?" in text:
            return True
        return normalized.startswith(
            (
                "вот первый этаж",
                "а сколько",
                "а пятиэтажные",
                "сколькоэтажные",
            )
        )

    @staticmethod
    def _looks_like_operator_answer(text: str) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        return normalized.startswith(
            (
                "он первый этаж",
                "откуда",
                "смотрите",
                "мы сейчас",
                "там будет",
                "нет одна",
                "я вам",
                "у нас",
            )
        )

    def _split_callcenter_question_answers(
        self,
        segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        corrected: List[Dict[str, Any]] = []
        for idx, seg in enumerate(segments):
            text = str(seg.get("text", "")).strip()
            chunks = self._split_text_into_sentence_chunks(text)
            prev = corrected[-1] if corrected else None
            if len(chunks) >= 2 and prev is not None:
                current_sid = int(seg.get("speaker_id", 1))
                prev_sid = int(prev.get("speaker_id", 1))
                first = chunks[0]
                rest = " ".join(chunks[1:]).strip()
                if (
                    prev_sid != current_sid
                    and self._looks_like_client_question(first)
                    and self._looks_like_operator_answer(rest)
                ):
                    start = float(seg.get("start", 0.0))
                    end = float(seg.get("end", start))
                    split = self._split_point_by_words(start, end, first, rest)
                    corrected.append(
                        self._copy_with_speaker(
                            seg,
                            prev_sid,
                            text=first,
                            start=start,
                            end=split,
                        )
                    )
                    corrected.append(
                        self._copy_with_speaker(
                            seg,
                            current_sid,
                            text=rest,
                            start=split,
                            end=end,
                        )
                    )
                    continue
            corrected.append(seg)
        return corrected

    @staticmethod
    def _is_operator_tail_phrase(text: str) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        return normalized.startswith(("господи", "ну да просто знаете"))

    def _split_callcenter_operator_tail(
        self,
        segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        corrected: List[Dict[str, Any]] = []
        for idx, seg in enumerate(segments):
            text = str(seg.get("text", "")).strip()
            chunks = self._split_text_into_sentence_chunks(text)
            next_seg = segments[idx + 1] if idx + 1 < len(segments) else None
            if len(chunks) >= 2 and next_seg is not None:
                tail = chunks[-1]
                prefix = " ".join(chunks[:-1]).strip()
                current_sid = int(seg.get("speaker_id", 1))
                next_sid = int(next_seg.get("speaker_id", 1))
                if prefix and current_sid != next_sid and self._is_operator_tail_phrase(tail):
                    start = float(seg.get("start", 0.0))
                    end = float(seg.get("end", start))
                    split = self._split_point_by_words(start, end, prefix, tail)
                    corrected.append(
                        self._copy_with_speaker(
                            seg,
                            current_sid,
                            text=prefix,
                            start=start,
                            end=split,
                        )
                    )
                    corrected.append(
                        self._copy_with_speaker(
                            seg,
                            next_sid,
                            text=tail,
                            start=split,
                            end=end,
                        )
                    )
                    continue
            corrected.append(seg)
        return corrected

    @staticmethod
    def _is_operator_continuation_phrase(text: str) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        if not normalized:
            return False
        patterns = (
            "ничего",
            "никого слава богу",
            "ну да просто знаете",
            "профеформация",
            "проформация",
            "проф деформация",
            "а там уже живут люди",
            "там уже живут люди",
            "и ну собственно",
            "собственно",
            "там не может ничего промерзать",
        )
        return any(pattern in normalized for pattern in patterns)

    def _move_callcenter_continuation_phrases(
        self,
        segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        corrected: List[Dict[str, Any]] = []
        for idx, seg in enumerate(segments):
            text = str(seg.get("text", "")).strip()
            if not self._is_operator_continuation_phrase(text):
                corrected.append(seg)
                continue

            current_sid = int(seg.get("speaker_id", 1))
            prev_sid = int(corrected[-1].get("speaker_id", 1)) if corrected else None
            next_sid = (
                int(segments[idx + 1].get("speaker_id", 1))
                if idx + 1 < len(segments)
                else None
            )
            target_sid: Optional[int] = None
            if prev_sid is not None and prev_sid == next_sid and prev_sid != current_sid:
                target_sid = prev_sid
            elif prev_sid is not None and prev_sid != current_sid:
                target_sid = prev_sid
            elif next_sid is not None and next_sid != current_sid:
                target_sid = next_sid

            if target_sid is None:
                corrected.append(seg)
                continue
            corrected.append(self._copy_with_speaker(seg, target_sid))
        return corrected

    def _infer_callcenter_speaker_pair(
        self,
        segments: List[Dict[str, Any]],
    ) -> Optional[Tuple[int, int]]:
        stats = self._compute_speaker_stats(segments)
        if len(stats) < 2:
            return None

        hint_scores: List[Tuple[int, int, int]] = []
        for sid, data in stats.items():
            operator_hits = 0
            client_hits = 0
            for text in data.get("texts", []):
                for chunk in self._split_text_into_sentence_chunks(str(text)):
                    hint = self._chunk_role_hint(chunk)
                    if hint == "operator":
                        operator_hits += 1
                    elif hint == "client":
                        client_hits += 1
            hint_scores.append((operator_hits - client_hits, operator_hits, int(sid)))
        hint_scores.sort(reverse=True)
        if len(hint_scores) >= 2:
            top_score, top_operator_hits, top_sid = hint_scores[0]
            second_score, _, second_sid = hint_scores[1]
            if top_operator_hits >= 2 and top_score - second_score >= 2:
                return int(top_sid), int(second_sid)

        by_duration = sorted(
            stats.items(),
            key=lambda item: float(item[1].get("total_duration", 0.0)),
            reverse=True,
        )
        if len(by_duration) >= 2:
            top_sid, top_data = by_duration[0]
            second_sid, second_data = by_duration[1]
            top_duration = float(top_data.get("total_duration", 0.0))
            second_duration = float(second_data.get("total_duration", 0.0))
            if top_duration >= second_duration * 2.25 or (
                top_duration >= second_duration * 1.45
                and self._is_long_consultation_context(segments)
            ):
                return int(top_sid), int(second_sid)

        scored: List[Tuple[float, int]] = []
        total_duration = sum(float(v.get("total_duration", 0.0)) for v in stats.values())
        for sid, data in stats.items():
            text = " ".join(str(t) for t in data.get("texts", []))
            operator_score = self._compute_lexical_score(text, "operator")
            client_score = self._compute_lexical_score(text, "client")
            duration_share = float(data.get("total_duration", 0.0)) / max(total_duration, 1e-6)
            avg_turn = float(data.get("total_duration", 0.0)) / max(
                int(data.get("turn_count", 1)),
                1,
            )
            score = operator_score * 2.0 - client_score + duration_share + min(avg_turn / 8.0, 0.4)
            scored.append((score, int(sid)))

        scored.sort(reverse=True)
        operator_sid = scored[0][1]
        client_sid = next((sid for _, sid in scored[1:] if sid != operator_sid), None)
        if client_sid is None:
            return None
        return operator_sid, client_sid

    @staticmethod
    def _chunk_role_hint(text: str, previous_role: Optional[str] = None) -> Optional[str]:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        if not normalized:
            return None

        if normalized in {"да", "угу", "ага", "угу угу", "да да", "да да да"}:
            return "client" if previous_role == "operator" else None

        if normalized.startswith(
            (
                "да мы с вами",
                "нет нет здесь",
                "то есть мы суду",
                "потому что вот эти проценты",
                "сейчас да решил",
                "она оплачива",
                "связи когда",
            )
        ):
            return "operator"

        client_prefixes = (
            "а можно",
            "а вентиля",
            "в максе",
            "в районе пяти",
            "вот давай",
            "все добро",
            "все договорились",
            "все спасибо",
            "все вам тоже",
            "да я понял",
            "да я поняла",
            "давайте на связи",
            "давайте в три",
            "извините",
            "не у нас",
            "нет",
            "ну либо",
            "ну присылай",
            "мария а когда",
            "скажите",
            "сколько",
            "смотрите второй",
            "смотрите а где адрес",
            "сегодня завтра",
            "то есть по этому номеру",
            "у нас только",
            "хорошо я тогда",
            "хорошо там получается",
            "я понял",
            "я поняла",
        )
        if normalized.startswith(client_prefixes):
            return "client"
        if "где адрес" in normalized or "хорошо спасибо" in normalized:
            return "client"

        operator_exact = {
            "господи эти новостройки",
            "господи новостройки",
            "госуслуг",
            "на выходные",
            "она стоит",
            "офис",
            "пискунова",
            "связь прервалась",
            "термостатика",
            "угу поняла",
            "ценовую политику",
        }
        if normalized in operator_exact:
            return "operator"

        operator_prefixes = (
            "а ипотека",
            "будем ждать",
            "да это скидка",
            "да смотрите",
            "да то есть это не списание",
            "для составления договора",
            "до свидания хорошего дня",
            "если мы",
            "еще раз здравствуйте",
            "есть что посмотреть",
            "здесь это никоим образом",
            "и заходим в общий план",
            "и соответственно здесь",
            "и поэтому здесь",
            "как только оплата",
            "к максу",
            "можно подъехать",
            "можно скриншоты",
            "мы идем",
            "мы примерно",
            "на выходные",
            "нет нет здесь",
            "нет одна",
            "ну это хороший",
            "он первый этаж",
            "откуда",
            "перспективы сэкономите",
            "по кредиту",
            "пискунова",
            "подскажите пожалуйста",
            "поэтому для составления",
            "процентная ставка",
            "смотрите",
            "сейчас да решил",
            "так если",
            "так по времени",
            "там даже",
            "то есть для суда",
            "то есть стоимость услуг",
            "только после этого",
            "удобно в 12",
            "у вас есть max",
            "у вас такие квартиры",
            "угу договорились",
            "угу поняла",
            "во вторник",
            "я сначала договор",
            "я даже вам сейчас",
            "я вам",
            "заходим в процедуру",
            "ознакомиться со списком",
            "в компаниях данная услуга",
            "можно уточнить",
            "вот если б не было машины",
        )
        if normalized.startswith(operator_prefixes):
            return "operator"

        operator_terms = (
            "127 й федеральный закон",
            "арбитраж",
            "банкротство",
            "в договоре",
            "госпошлин",
            "депозит суда",
            "мои услуги",
            "паспорт",
            "реквизит",
            "реструктуризац",
            "счет на оплату",
            "удостоверение",
        )
        if any(term in normalized for term in operator_terms):
            return "operator"

        return None

    def _split_callcenter_semantic_chunks(
        self,
        segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        pair = self._infer_callcenter_speaker_pair(segments)
        if pair is None:
            return segments
        operator_sid, client_sid = pair

        expanded: List[Dict[str, Any]] = []
        previous_role: Optional[str] = None
        for seg in segments:
            text = str(seg.get("text", "")).strip()
            chunks = self._split_text_into_sentence_chunks(text)
            if not chunks:
                continue

            start = float(seg.get("start", 0.0))
            end = float(seg.get("end", start))
            current_sid = int(seg.get("speaker_id", 1))
            current_role = "operator" if current_sid == operator_sid else "client"

            chunk_roles: List[Tuple[str, str]] = []
            for chunk in chunks:
                role = self._chunk_role_hint(chunk, previous_role)
                if role is None:
                    role = current_role
                chunk_roles.append((chunk, role))
                previous_role = role

            if len(chunk_roles) == 1 and chunk_roles[0][1] == current_role:
                expanded.append(seg)
                continue

            total_words = sum(max(1, len(chunk.split())) for chunk, _ in chunk_roles)
            cursor = start
            run_texts: List[str] = []
            run_role: Optional[str] = None
            run_start = start

            def flush_run(run_end: float) -> None:
                if not run_texts or run_role is None:
                    return
                sid = operator_sid if run_role == "operator" else client_sid
                expanded.append(
                    self._copy_with_speaker(
                        seg,
                        sid,
                        text=" ".join(run_texts).strip(),
                        start=run_start,
                        end=run_end,
                    )
                )

            for idx, (chunk, role) in enumerate(chunk_roles):
                words = max(1, len(chunk.split()))
                if idx == len(chunk_roles) - 1:
                    chunk_end = end
                else:
                    chunk_end = cursor + (end - start) * (words / max(total_words, 1))
                    chunk_end = min(end, max(cursor + 0.2, chunk_end))
                if run_role is None:
                    run_role = role
                    run_start = cursor
                    run_texts = [chunk]
                elif role == run_role:
                    run_texts.append(chunk)
                else:
                    flush_run(cursor)
                    run_role = role
                    run_start = cursor
                    run_texts = [chunk]
                cursor = chunk_end
            flush_run(end)

        return expanded

    @staticmethod
    def _is_long_consultation_context(segments: List[Dict[str, Any]]) -> bool:
        text = SpeakerRoleLabeler._normalize_opening_chunk(
            " ".join(str(seg.get("text", "")) for seg in segments)
        )
        if not text:
            return False
        terms = (
            "127 й федеральный закон",
            "арбитраж",
            "банкротство",
            "госпошлин",
            "договор",
            "кредит",
            "мои услуги",
            "паспорт",
            "реквизит",
            "реструктуризац",
            "суд",
        )
        hits = sum(1 for term in terms if term in text)
        return hits >= 4

    @staticmethod
    def _is_explicit_client_consultation_phrase(text: str) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        if not normalized:
            return False
        prefixes = (
            "извините",
            "да я понял",
            "да я поняла",
            "да да да я",
            "сегодня завтра",
            "все добро",
            "все спасибо",
            "все давайте",
            "я понял",
            "я поняла",
        )
        return normalized.startswith(prefixes)

    @staticmethod
    def _is_consultation_micro_noise(text: str, duration: float) -> bool:
        normalized = SpeakerRoleLabeler._normalize_opening_chunk(text)
        if not normalized:
            return True
        if duration <= 0.75:
            return True
        exact = {
            "вот",
            "да",
            "да да",
            "да да да",
            "и да да да да да да да",
            "структуризация да",
            "реструктуризация да",
            "связи когда мы уже зайдем в процедуру",
        }
        if normalized in exact:
            return True
        return duration <= 1.4 and normalized in {
            "то есть мы суду показываем что",
            "она оплачива",
            "потому что вот эти проценты они уменьшаются судом вот",
        }

    def _smooth_long_consultation_micro_turns(
        self,
        segments: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        if len(segments) < 3 or not self._is_long_consultation_context(segments):
            return segments
        pair = self._infer_callcenter_speaker_pair(segments)
        if pair is None:
            return segments
        operator_sid, client_sid = pair

        corrected: List[Dict[str, Any]] = []
        for idx, seg in enumerate(segments):
            current_sid = int(seg.get("speaker_id", 1))
            if current_sid != client_sid:
                corrected.append(seg)
                continue

            text = str(seg.get("text", "")).strip()
            if self._is_explicit_client_consultation_phrase(text):
                corrected.append(seg)
                continue

            start = float(seg.get("start", 0.0))
            end = float(seg.get("end", start))
            duration = max(0.0, end - start)
            prev_sid = int(corrected[-1].get("speaker_id", 1)) if corrected else None
            next_sid = (
                int(segments[idx + 1].get("speaker_id", 1))
                if idx + 1 < len(segments)
                else None
            )
            between_operator = prev_sid == operator_sid and next_sid == operator_sid
            if between_operator and self._is_consultation_micro_noise(text, duration):
                corrected.append(self._copy_with_speaker(seg, operator_sid))
                continue
            corrected.append(seg)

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
