from __future__ import annotations

import re
from typing import List, Tuple

from logger import NestLogger


class AsrLexiconNormalizer:
    """Легкая пост-коррекция типовых telephony/business терминов."""

    PHRASE_REPLACEMENTS: List[Tuple[str, str]] = [
        (r"\bтелеграм+\w*\b", "Telegram"),
        (r"\bватс+ап+\w*\b", "WhatsApp"),
        (r"\bвацап+\w*\b", "WhatsApp"),
        (r"\bвотс+ап+\w*\b", "WhatsApp"),
        (r"\bвайлд\s*бер+и[зс]\w*\b", "Wildberries"),
        (r"\bозон\b", "Ozon"),
        (r"\bавито\b", "Avito"),
        (r"\bяндекс\s*п(?:е|э)й\b", "Яндекс Пэй"),
        (r"\bяндекс\s*маркет\b", "Яндекс Маркет"),
        (r"\bсплит\b", "Сплит"),
        (r"\bm\s*22\b", "M22"),
        (r"\bм\s*22\b", "M22"),
        (r"\bм\s*двадцать\s*два\b", "M22"),
        (r"\bresanta\b", "Resanta"),
        (r"\bресанта\b", "Resanta"),
        (r"\bмакс\b", "MAX"),
        (r"\bозон\s+вайлдберриз\b", "Ozon, Wildberries"),
    ]

    TOKEN_REPLACEMENTS = {
        "монипула": "манипула",
        "монипулы": "манипулы",
        "монипул": "манипул",
        "монипульный": "манипульный",
        "ватсап": "WhatsApp",
        "телеграмм": "Telegram",
        "телеграм": "Telegram",
        "авито": "Avito",
        "озон": "Ozon",
        "ресанта": "Resanta",
    }

    def __init__(self, config):
        self.config = config
        self.logger = NestLogger(
            name="AsrLexiconNormalizer",
            level=config.LOG_LEVEL,
            context="AsrLexicon",
        )
        self.enabled = bool(getattr(config, "ASR_LEXICON_NORMALIZATION_ENABLED", True))
        self._compiled_phrase_replacements = [
            (re.compile(pattern, re.IGNORECASE), replacement)
            for pattern, replacement in self.PHRASE_REPLACEMENTS
        ]

    def normalize_text(self, text: str) -> str:
        if not self.enabled or not text or not text.strip():
            return text

        normalized = text
        for pattern, replacement in self._compiled_phrase_replacements:
            normalized = pattern.sub(replacement, normalized)

        parts = re.split(r"(\s+)", normalized)
        for idx, part in enumerate(parts):
            if not part or part.isspace():
                continue
            cleaned = re.sub(r"(^[^\w]+|[^\w]+$)", "", part, flags=re.UNICODE)
            replacement = self.TOKEN_REPLACEMENTS.get(cleaned.lower())
            if not replacement:
                continue
            parts[idx] = part.replace(cleaned, replacement, 1)

        normalized = "".join(parts)
        normalized = re.sub(r"\s+", " ", normalized).strip()
        return normalized
