#!/usr/bin/env python3
"""CLI: scaffold a new per-call golden entry.

Зачем: чтобы добавить новую компанию/звонок в регрессионный набор без правки
монолитного JSON и merge-конфликтов. Файл попадает в
``worker/test_data/reports/{gate}/<slug>-<short>.json`` и автоматически
подхватывается ``evaluate_diarization_quality.py --golden <dir>``.

Пример:
  python scripts/add_call.py \\
    --gate fid --company NewCorp --record-id <uuid> \\
    --audio-url https://example.com/call.mp3 \\
    --contains "Пока не знаем" --absent "Пиздец" \\
    --different "А вы свободны" "не свободна" \\
    --same "Альфа Девеломент" "Связь прервалась"
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def slugify(text: str) -> str:
    s = re.sub(r"[^\w\-]+", "-", text.strip().lower(), flags=re.UNICODE)
    return re.sub(r"-+", "-", s).strip("-") or "call"


def parse_pair(values: list[str]) -> list[list[str]]:
    out: list[list[str]] = []
    for raw in values or []:
        parts = [p.strip() for p in raw.split("|") if p.strip()]
        if len(parts) < 2:
            raise SystemExit(
                f"--different/--same/--monologue expects pipe-separated phrases, got: {raw!r}"
            )
        out.append(parts)
    return out


def build_record(args: argparse.Namespace) -> dict:
    expectations: list[dict] = []
    for phrase in args.contains or []:
        expectations.append({"type": "contains", "phrase": phrase})
    for phrase in args.absent or []:
        expectations.append({"type": "absent", "phrase": phrase, "threshold": 0.85})
    for phrases in parse_pair(args.different):
        expectations.append({"type": "different_speaker", "phrases": phrases, "min_found": len(phrases)})
    for phrases in parse_pair(args.same):
        expectations.append({"type": "same_speaker", "phrases": phrases, "min_found": len(phrases)})
    for phrases in parse_pair(args.monologue):
        expectations.append({"type": "monologue", "phrases": phrases, "min_found": max(2, len(phrases) - 1), "min_same_ratio": 0.75})

    record = {
        "company": args.company,
        "record_id": args.record_id,
        "filename": args.filename or f"{slugify(args.company)}-{args.record_id.split('-')[0]}.mp3",
        "audio_url": args.audio_url,
        "expected_speakers": args.expected_speakers,
        "expectations": expectations,
    }
    if args.min_speaker_changes is not None:
        record["min_speaker_changes"] = args.min_speaker_changes
    if args.max_speaker_changes is not None:
        record["max_speaker_changes"] = args.max_speaker_changes
    return record


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--gate", choices=("fid", "diar"), required=True,
                   help="fid → reports/fid/ (строгий ASR-fidelity gate); diar → reports/diar/ (мягкий фразовый)")
    p.add_argument("--company", required=True)
    p.add_argument("--record-id", required=True)
    p.add_argument("--audio-url", required=True)
    p.add_argument("--filename", default=None, help="Имя файла для скачивания (по умолч: <slug>-<short>.mp3)")
    p.add_argument("--expected-speakers", type=int, default=2)
    p.add_argument("--min-speaker-changes", type=int, default=None)
    p.add_argument("--max-speaker-changes", type=int, default=None)
    p.add_argument("--contains", action="append", default=[],
                   help='Фраза, которая ОБЯЗАНА быть в расшифровке (повтор для нескольких)')
    p.add_argument("--absent", action="append", default=[],
                   help='Фраза, которой ОБЯЗАНО НЕ БЫТЬ (галлюцинация ASR; threshold 0.85). Повтор.')
    p.add_argument("--different", action="append", default=[],
                   help='Две фразы через "|", которые должны быть приписаны РАЗНЫМ спикерам. Повтор.')
    p.add_argument("--same", action="append", default=[],
                   help='Фразы через "|", которые должны быть приписаны ОДНОМУ спикеру. Повтор.')
    p.add_argument("--monologue", action="append", default=[],
                   help='Фразы через "|" из длинного монолога одного спикера. Повтор.')
    p.add_argument("--force", action="store_true", help="Перезаписать существующий файл")
    args = p.parse_args()

    record = build_record(args)
    out_dir = ROOT / "test_data" / "reports" / args.gate
    out_dir.mkdir(parents=True, exist_ok=True)
    short = args.record_id.split("-")[0]
    fname = f"{slugify(args.company)}-{short}.json"
    fpath = out_dir / fname
    if fpath.exists() and not args.force:
        print(f"refusing to overwrite {fpath} (use --force)", file=sys.stderr)
        sys.exit(2)
    with fpath.open("w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
    print(f"wrote {fpath} ({len(record['expectations'])} expectations)")
    print(f"run: python scripts/evaluate_diarization_quality.py --golden test_data/reports/{args.gate}/ --records {args.record_id} --download")


if __name__ == "__main__":
    main()
