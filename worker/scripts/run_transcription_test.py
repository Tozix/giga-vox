#!/usr/bin/env python3
"""
Тестовый скрипт транскрибации воркера без Master/WebSocket.

Запуск из корня воркера:
  python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2
  python scripts/run_transcription_test.py /path/to/audio.mp3 --no-diarization

Проверяет диаризацию: при включённой диаризации без fallback выводит предупреждение, если обнаружен только один спикер.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time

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
        "audio_path", type=str, help="Путь к аудиофайлу (WAV, MP3, OGG и др.)"
    )
    p.add_argument("--diarization", action="store_true", default=True)
    p.add_argument("--no-diarization", action="store_true")
    p.add_argument(
        "--speaker-mode",
        type=str,
        choices=("fixed_2", "auto"),
        default="fixed_2",
    )
    p.add_argument("--num-speakers", type=int, default=None)
    p.add_argument("--max-speakers", type=int, default=None)
    p.add_argument("--model", type=str, default=None)
    p.add_argument(
        "--punctuation",
        type=str,
        choices=("basic", "advanced", "none"),
        default="basic",
    )
    p.add_argument("--check-speakers", action="store_true", default=True)
    p.add_argument("--no-check-speakers", action="store_true")
    p.add_argument("--json", action="store_true", help="JSON вывод (compact)")
    p.add_argument(
        "--summary",
        action="store_true",
        help="Сводка по спикерам и turn boundaries",
    )
    p.add_argument(
        "--segments",
        type=int,
        default=0,
        help="Сколько сегментов показать (0 = не показывать)",
    )
    args = p.parse_args()
    if args.no_diarization:
        args.diarization = False
    if args.no_check_speakers:
        args.check_speakers = False
    return args


def _count_unique_speakers(segments: list) -> set:
    out = set()
    for s in segments or []:
        sp = s.get("speaker") or ("SPEAKER " + str(s.get("speaker_id", 1)))
        out.add(str(sp).strip())
    return out


def _speaker_stats(segments: list):
    stats = {}
    for s in segments or []:
        sid = int(s.get("speaker_id", 1))
        dur = float(s.get("end", 0)) - float(s.get("start", 0))
        if sid not in stats:
            stats[sid] = [0, 0.0]
        stats[sid][0] += 1
        stats[sid][1] += dur
    return stats


def _fmt_dur(seconds: float) -> str:
    m = int(seconds) // 60
    s = seconds - m * 60
    return f"{m}m {s:.1f}s"


def _print_summary(segments: list):
    speakers = _count_unique_speakers(segments)
    stats = _speaker_stats(segments)
    print("\n=== SPEAKERS ===")
    print(f"  {len(speakers)} unique speakers: {sorted(speakers)}")
    for sid in sorted(stats.keys()):
        cnt, dur = stats[sid]
        print(f"  SPEAKER {sid}: {cnt} turns, {_fmt_dur(dur)}")
    turns = [s for s in segments if "speaker_id" in s]
    boundaries = sum(
        1
        for i in range(len(turns) - 1)
        if turns[i].get("speaker_id") != turns[i + 1].get("speaker_id")
    )
    print(f"  Speaker changes: {boundaries}")


def main() -> None:
    args = parse_args()
    if not os.path.isfile(args.audio_path):
        print(f"Ошибка: файл не найден: {args.audio_path}", file=sys.stderr)
        sys.exit(1)

    init_torch()
    config = Config()
    model = args.model or config.MODEL_TYPE

    backend = getattr(config, "DIARIZATION_BACKEND", "senko")
    print(f"=== {os.path.basename(args.audio_path)} ===")
    print(f"  model={model}, punct={args.punctuation}")
    print(
        f"  diarization={args.diarization}, backend={backend}, mode={args.speaker_mode}"
    )
    if args.num_speakers:
        print(f"  num_speakers={args.num_speakers}")
    if args.max_speakers:
        print(f"  max_speakers={args.max_speakers}")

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
        print(f"\nОшибка: {e}", file=sys.stderr)
        import traceback

        traceback.print_exc()
        sys.exit(1)

    elapsed = time.perf_counter() - start_wall
    duration_sec = result.get("duration_seconds")
    ext = result.get("extended_result") or {}
    diar = ext.get("diarization") or {}
    segs = ext.get("segments") or []
    rtf = elapsed / duration_sec if duration_sec else None

    # === TIMING ===
    print(f"\n=== TIMING ===")
    print(f"  wall_time:  {elapsed:.1f}s")
    if duration_sec:
        print(f"  audio:      {duration_sec:.1f}s")
        print(f"  RTF:        {rtf:.3f}")
    proc_time = result.get("processing_time", 0)
    print(f"  asr_time:   {proc_time:.1f}s")
    diar_time = elapsed - proc_time
    if diar_time > 0:
        print(f"  diar_time:  ~{diar_time:.1f}s")
    print(f"  segments:    {len(segs)}")

    # === DIARIZATION CONFIG ===
    print(f"\n=== DIARIZATION ===")
    print(f"  pipeline:        {diar.get('pipeline', '?')}")
    print(f"  diar_segs:       {diar.get('diarization_segments_count', 0)}")
    print(f"  assigned_segs:   {diar.get('assigned_segments_count', 0)}")
    if diar.get("fallback_reason"):
        print(f"  fallback:       {diar.get('fallback_reason')[:80]}")

    # === SPEAKERS ===
    if segs:
        speakers = _count_unique_speakers(segs)
        stats = _speaker_stats(segs)
        print(f"\n=== SPEAKERS ({len(speakers)}) ===")
        for sid in sorted(stats.keys()):
            cnt, dur = stats[sid]
            print(f"  SPEAKER {sid}: {cnt} turns, {_fmt_dur(dur)}")
        turns_list = [s for s in segs if "speaker_id" in s]
        changes = sum(
            1
            for i in range(len(turns_list) - 1)
            if turns_list[i].get("speaker_id") != turns_list[i + 1].get("speaker_id")
        )
        print(f"  speaker_changes: {changes}")

    # === SEGMENTS (optional) ===
    if args.segments > 0 and segs:
        print(f"\n=== SEGMENTS (first {args.segments}) ===")
        for i, s in enumerate(segs[: args.segments]):
            start = s.get("start", 0)
            end = s.get("end", 0)
            sp = s.get("speaker", "?")
            text = (s.get("text") or "")[:70]
            if len((s.get("text") or "")) > 70:
                text += "..."
            print(f"  [{start:6.1f}-{end:6.1f}s] {sp}: {text}")
        if len(segs) > args.segments:
            print(f"  ... and {len(segs) - args.segments} more")

    # === SPEAKER TEXT ===
    if not args.json:
        speaker_text = ext.get("speaker_text") or ""
        if speaker_text:
            lines = speaker_text.strip().split("\n")
            print(f"\n=== SPEAKER TEXT ({len(lines)} lines) ===")
            for line in lines:
                print(f"  {line}")
        else:
            print(f"\n=== SPEAKER TEXT === (empty)")

    # === JSON ===
    if args.json:
        print("\n=== JSON ===")
        print(
            json.dumps(
                {
                    "audio": os.path.basename(args.audio_path),
                    "wall_time": round(elapsed, 1),
                    "duration": duration_sec,
                    "rtf": round(rtf, 3) if rtf else None,
                    "asr_time": round(proc_time, 1),
                    "backend": diar.get("backend"),
                    "diar_segs": diar.get("diarization_segments_count", 0),
                    "assigned_segs": diar.get("assigned_segments_count", 0),
                    "speakers": len(_count_unique_speakers(segs)),
                    "turns": len(segs),
                    "speaker_stats": {
                        f"SPEAKER {sid}": {"turns": cnt, "dur": round(dur, 1)}
                        for sid, (cnt, dur) in _speaker_stats(segs).items()
                    },
                    "transcript": ext.get("normalized_text", ""),
                    "segments": [
                        {
                            "start": s["start"],
                            "end": s["end"],
                            "speaker": s.get("speaker"),
                            "text": s.get("text"),
                        }
                        for s in segs
                    ],
                },
                ensure_ascii=False,
            )
        )

    # === WARNINGS ===
    if args.diarization and args.check_speakers and not diar.get("fallback_reason"):
        speakers = _count_unique_speakers(segs)
        if len(speakers) <= 1 and segs:
            mer_cos = getattr(config, "DIARIZATION_MER_COS", 0.9)
            if mer_cos >= 0.98:
                print(
                    f"\n⚠️ Один спикер (mer_cos={mer_cos}). "
                    "Попробуйте 0.99 или принять ограничение senko.",
                    file=sys.stderr,
                )
            else:
                print(
                    "\n⚠️ Один спикер вместо двух. Попробуйте DIARIZATION_MER_COS=0.98",
                    file=sys.stderr,
                )
        elif len(speakers) > 1:
            print(f"\n✓ {len(speakers)} speakers detected")


if __name__ == "__main__":
    main()
