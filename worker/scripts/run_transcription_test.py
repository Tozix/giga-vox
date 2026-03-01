#!/usr/bin/env python3
"""
Тестовый скрипт транскрибации воркера без Master/WebSocket.

Запуск из корня воркера:
  python scripts/run_transcription_test.py /path/to/audio.wav [--diarization] [--speaker-mode fixed_2] [--num-speakers 2]
  python scripts/run_transcription_test.py /path/to/audio.mp3 --no-diarization

Проверяет диаризацию: при включённой диаризации без fallback выводит предупреждение, если обнаружен только один спикер.
"""
from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time

# Корень воркера в PYTHONPATH для импорта config/services
_worker_root = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
if _worker_root not in sys.path:
    sys.path.insert(0, _worker_root)

from config.config import Config
from services.task_executor import init_torch, execute_transcription


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Тест транскрибации воркера (локальный файл, без WS).",
    )
    p.add_argument(
        "audio_path",
        type=str,
        help="Путь к аудиофайлу (WAV, MP3 и др.)",
    )
    p.add_argument(
        "--diarization",
        action="store_true",
        default=True,
        help="Включить диаризацию (по умолчанию: включена)",
    )
    p.add_argument(
        "--no-diarization",
        action="store_true",
        help="Отключить диаризацию",
    )
    p.add_argument(
        "--speaker-mode",
        type=str,
        choices=("fixed_2", "auto"),
        default="fixed_2",
        help="Режим спикеров: fixed_2 или auto (по умолчанию: fixed_2)",
    )
    p.add_argument(
        "--num-speakers",
        type=int,
        default=None,
        help="Ожидаемое число спикеров (для fixed_2 по умолчанию 2)",
    )
    p.add_argument(
        "--max-speakers",
        type=int,
        default=None,
        help="Максимум спикеров (для режима auto)",
    )
    p.add_argument(
        "--model",
        type=str,
        default=None,
        help="Модель ASR (по умолчанию из конфига)",
    )
    p.add_argument(
        "--punctuation",
        type=str,
        choices=("basic", "advanced", "none"),
        default="basic",
        help="Режим пунктуации (по умолчанию: basic)",
    )
    p.add_argument(
        "--check-speakers",
        action="store_true",
        default=True,
        help="Проверять, что при диаризации больше одного спикера (по умолчанию: да)",
    )
    p.add_argument(
        "--no-check-speakers",
        action="store_true",
        help="Не выводить предупреждение при одном спикере",
    )
    args = p.parse_args()
    if args.no_diarization:
        args.diarization = False
    if args.no_check_speakers:
        args.check_speakers = False
    return args


def _count_unique_speakers(segments: list) -> set:
    """Возвращает множество меток спикеров из segments (speaker или speaker_id)."""
    out = set()
    for s in segments or []:
        sp = s.get("speaker") or ("SPEAKER " + str(s.get("speaker_id", 1)))
        out.add(str(sp).strip())
    return out


def main() -> None:
    args = parse_args()
    if not os.path.isfile(args.audio_path):
        print(f"Ошибка: файл не найден: {args.audio_path}", file=sys.stderr)
        sys.exit(1)

    init_torch()
    config = Config()
    model = args.model or config.MODEL_TYPE

    print(f"Аудио: {args.audio_path}")
    print(f"Модель: {model}, пунктуация: {args.punctuation}")
    print(f"Диаризация: {args.diarization}, speaker_mode={args.speaker_mode}, num_speakers={args.num_speakers}, max_speakers={args.max_speakers}")
    print("-" * 60)

    start_wall = time.perf_counter()
    try:
        result = asyncio.run(
            execute_transcription(
                file_path=args.audio_path,
                punctuation_mode=args.punctuation,
                model=model,
                diarization_enabled=args.diarization,
                speaker_mode=args.speaker_mode,
                num_speakers=args.num_speakers,
                max_speakers=args.max_speakers,
            )
        )
    except Exception as e:
        print(f"Ошибка: {e}", file=sys.stderr)
        import traceback
        traceback.print_exc()
        sys.exit(1)

    elapsed = time.perf_counter() - start_wall
    duration_sec = result.get("duration_seconds")
    ext = result.get("extended_result") or {}
    diar = ext.get("diarization") or {}

    print(f"Время выполнения: {elapsed:.2f} с")
    if duration_sec is not None:
        print(f"Длительность аудио: {duration_sec:.2f} с")
    print()
    print("--- Diarization ---")
    print(f"  enabled: {diar.get('enabled')}")
    print(f"  backend: {diar.get('backend')}")
    print(f"  pipeline: {diar.get('pipeline')}")
    print(f"  mode: {diar.get('mode')}")
    print(f"  num_speakers: {diar.get('num_speakers')}")
    print(f"  max_speakers: {diar.get('max_speakers')}")
    print(f"  mer_cos (config): {getattr(config, 'DIARIZATION_MER_COS', '?')}")
    print(f"  diarization_segments_count: {diar.get('diarization_segments_count')}")
    print(f"  assigned_segments_count: {diar.get('assigned_segments_count')}")
    if diar.get("fallback_reason"):
        print(f"  fallback_reason: {diar.get('fallback_reason')}")
    print()
    # Сегменты с временными метками и спикерами (чтобы видеть разбивку)
    segs = ext.get("segments") or []
    if segs:
        print("--- Сегменты диаризации (время → спикер) ---")
        for i, s in enumerate(segs[:40]):
            start = s.get("start", 0)
            end = s.get("end", 0)
            sp = s.get("speaker", "SPEAKER 1")
            text = (s.get("text") or "")[:50]
            if len((s.get("text") or "")) > 50:
                text += "..."
            print(f"  [{start:.1f}s - {end:.1f}s] {sp}: {text}")
        if len(segs) > 40:
            print(f"  ... всего сегментов: {len(segs)}")
        print()
    print("--- speaker_text (фрагмент) ---")
    speaker_text = ext.get("speaker_text") or ""
    if speaker_text:
        lines = speaker_text.strip().split("\n")
        for i, line in enumerate(lines[:20]):
            print(f"  {line}")
        if len(lines) > 20:
            print(f"  ... ещё {len(lines) - 20} строк")
    else:
        print("  (пусто)")
    print()
    if ext.get("speaker_text_with_timestamps"):
        print("--- speaker_text_with_timestamps (первые 5 строк) ---")
        for line in (ext.get("speaker_text_with_timestamps") or "").strip().split("\n")[:5]:
            print(f"  {line}")
        print()

    # Проверка «больше одного спикера»
    if args.diarization and args.check_speakers and not diar.get("fallback_reason"):
        segments = ext.get("segments") or []
        speakers = _count_unique_speakers(segments)
        if len(speakers) <= 1 and segments:
            mer_cos = getattr(config, "DIARIZATION_MER_COS", 0.9)
            if mer_cos >= 0.98:
                print("ПРЕДУПРЕЖДЕНИЕ: обнаружен один спикер (уже mer_cos=%.2f). Можно попробовать DIARIZATION_MER_COS=0.99 или принять ограничение senko для очень похожих голосов (см. senko FAQ)." % mer_cos, file=sys.stderr)
            else:
                print("ПРЕДУПРЕЖДЕНИЕ: обнаружен один спикер вместо двух. Попробуйте DIARIZATION_MER_COS=0.98 в .env (похожие голоса / разное качество записей).", file=sys.stderr)
        elif len(speakers) > 1:
            print(f"Спикеры в выводе: {sorted(speakers)}")


if __name__ == "__main__":
    main()
