#!/usr/bin/env python3
"""CLI: зарегистрировать voiceprint оператора для компании.

После регистрации (один раз на оператора) роль `operator` vs `client` в
звонках этой компании будет определяться **акустически** (сравнением
эмбеддингов кластеров диаризации с эталоном), без лексических правил.

Чтобы фича включилась в пайплайне:
  1. Зарегистрировать voiceprint'ы операторов командой ниже.
  2. В worker/.env выставить: VOICEPRINT_ENABLED=true
  3. Перезапустить воркер.

Примеры:

  # Один сэмпл — берём весь файл (предполагается чистая речь оператора).
  python scripts/enroll_operator.py \\
    --company 807893f9-904e-4e10-8354-5122e8776bd1 \\
    --name "Мария" \\
    --audio /path/to/maria-sample.mp3

  # Несколько сэмплов — эмбеддинги усреднятся (более устойчивый voiceprint).
  python scripts/enroll_operator.py \\
    --company 807893f9-904e-4e10-8354-5122e8776bd1 \\
    --name "Мария" \\
    --audio sample1.mp3 sample2.mp3 sample3.wav

  # Указать временные интервалы в одном файле (например, оператор говорит
  # с 5 до 25 секунд):
  python scripts/enroll_operator.py \\
    --company ... --name "Мария" \\
    --audio call1.mp3 \\
    --range 5.0 25.0

  # Посмотреть текущие voiceprint'ы компании:
  python scripts/enroll_operator.py --company ... --list

  # Удалить voiceprint оператора:
  python scripts/enroll_operator.py --company ... --name "Мария" --remove
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(WORKER_DIR))

# Suppress noisy warnings before heavy imports
import warnings
warnings.filterwarnings("ignore")
os.environ.setdefault("LOG_LEVEL", "WARN")

from config.config import Config  # noqa: E402
from services.voiceprint_service import VoiceprintService  # noqa: E402


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument(
        "--company",
        required=True,
        help="company_id (UUID или uuid-like строка из audioUrl `company_<id>`)",
    )
    p.add_argument("--name", help="Имя оператора (обязательно кроме --list)")
    p.add_argument(
        "--audio",
        nargs="+",
        help="Один или несколько аудиофайлов с речью оператора",
    )
    p.add_argument(
        "--range",
        nargs=2,
        type=float,
        action="append",
        metavar=("START_SEC", "END_SEC"),
        help="Временной интервал (повторяемый, по одному на каждый --audio в порядке). "
             "Если не указан — берётся весь файл.",
    )
    p.add_argument(
        "--list", action="store_true",
        help="Показать voiceprint'ы компании и выйти",
    )
    p.add_argument(
        "--remove", action="store_true",
        help="Удалить voiceprint оператора (--name обязателен)",
    )
    p.add_argument(
        "--no-overwrite", action="store_true",
        help="Запретить перезапись существующего voiceprint оператора",
    )
    return p.parse_args()


def cmd_list(svc: VoiceprintService, company_id: str) -> int:
    data = svc.load_for_company(company_id, as_full=True)
    operators = data.get("operators", []) or []
    if not operators:
        print(f"Для компании '{company_id}' voiceprint'ы не зарегистрированы")
        return 0
    print(f"Компания: {company_id}")
    print(f"Модель эмбеддинга: {data.get('model', '?')}")
    print(f"Размерность: {data.get('embedding_dim', '?')}")
    print(f"Операторы ({len(operators)}):")
    for op in operators:
        print(
            f"  - {op.get('name'):<30s} samples={op.get('samples_count', '?')} "
            f"enrolled_at={op.get('enrolled_at', '?')}"
        )
    return 0


def cmd_remove(svc: VoiceprintService, company_id: str, name: str) -> int:
    data = svc.load_for_company(company_id, as_full=True)
    ops = data.get("operators", []) or []
    before = len(ops)
    ops = [op for op in ops if op.get("name") != name]
    if len(ops) == before:
        print(f"Voiceprint '{name}' не найден для компании '{company_id}'", file=sys.stderr)
        return 2
    data["operators"] = ops
    svc._save(company_id, data)
    print(f"Voiceprint '{name}' удалён для компании '{company_id}'")
    return 0


def cmd_enroll(args: argparse.Namespace, svc: VoiceprintService) -> int:
    if not args.audio:
        print("--audio обязателен для регистрации (или --list / --remove)", file=sys.stderr)
        return 2
    for path in args.audio:
        if not os.path.isfile(path):
            print(f"Файл не найден: {path}", file=sys.stderr)
            return 2
    ranges = None
    if args.range:
        if len(args.range) == 1 and len(args.audio) > 1:
            ranges = [[(args.range[0][0], args.range[0][1])]] * len(args.audio)
        elif len(args.range) == len(args.audio):
            ranges = [[(r[0], r[1])] for r in args.range]
        else:
            print(
                "Число --range должно быть 1 (одно для всех файлов) или совпадать с "
                "количеством --audio файлов",
                file=sys.stderr,
            )
            return 2
    print(f"Регистрация voiceprint '{args.name}' для компании {args.company} "
          f"({len(args.audio)} файл(ов))...", flush=True)
    entry = svc.enroll(
        company_id=args.company,
        name=args.name,
        audio_paths=args.audio,
        time_ranges_per_audio=ranges,
        overwrite=not args.no_overwrite,
    )
    print(json.dumps({k: v for k, v in entry.items() if k != "embedding"},
                     ensure_ascii=False, indent=2))
    return 0


def main() -> None:
    args = parse_args()
    config = Config()
    svc = VoiceprintService(config)

    if args.list:
        sys.exit(cmd_list(svc, args.company))
    if args.remove:
        if not args.name:
            print("--name обязателен для --remove", file=sys.stderr)
            sys.exit(2)
        sys.exit(cmd_remove(svc, args.company, args.name))
    if not args.name:
        print("--name обязателен для регистрации (или используйте --list)", file=sys.stderr)
        sys.exit(2)
    sys.exit(cmd_enroll(args, svc))


if __name__ == "__main__":
    main()
