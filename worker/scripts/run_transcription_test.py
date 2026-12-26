#!/usr/bin/env python3
"""
Тестовый скрипт транскрибации воркера без Master/WebSocket.

Запуск из корня воркера:
  python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2
  python scripts/run_transcription_test.py /path/to/audio.mp3 --no-diarization
  python scripts/run_transcription_test.py /path/to/audio.wav --parallel 4

Проверяет диаризацию: при включённой диаризации без fallback выводит предупреждение, если обнаружен только один спикер.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import warnings
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List

warnings.filterwarnings("ignore", message=".*load_with_torchcodec.*")
warnings.filterwarnings("ignore", message=".*StreamingMediaDecoder.*")
warnings.filterwarnings("ignore", message=".*apply_effects_file.*")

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
    p.add_argument(
        "--model",
        type=str,
        default=None,
        choices=Config.ASR_MODELS,
        help=(
            f"Модель ASR (по умолчанию MODEL_TYPE={Config.MODEL_TYPE}; "
            f"доступно: {', '.join(Config.ASR_MODELS)})"
        ),
    )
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
    p.add_argument(
        "--parallel",
        type=int,
        default=0,
        help="Число параллельных прогонов (0 = последовательный). Для benchmark.",
    )
    p.add_argument(
        "--compare",
        action="store_true",
        help="Показать сравнение parallel=1 vs parallel=N",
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


async def _run_single(
    audio_path: str,
    diarization: bool,
    speaker_mode: str,
    punctuation: str,
    model: str,
    num_speakers: int | None,
    max_speakers: int | None,
) -> dict:
    start = time.perf_counter()
    result = await execute_transcription(
        file_path=audio_path,
        punctuation_mode=punctuation,
        model=model,
        diarization_enabled=diarization,
        speaker_mode=speaker_mode,
        num_speakers=num_speakers,
        max_speakers=max_speakers,
    )
    elapsed = time.perf_counter() - start
    return {"elapsed": elapsed, "result": result}


def _run_parallel(
    audio_path: str,
    diarization: bool,
    speaker_mode: str,
    punctuation: str,
    model: str,
    num_speakers: int | None,
    max_speakers: int | None,
    parallel: int,
) -> List[dict]:
    """Параллельный прогон через ThreadPoolExecutor."""
    with ThreadPoolExecutor(max_workers=parallel) as executor:
        futures = [
            executor.submit(
                asyncio.run,
                _run_single(
                    audio_path,
                    diarization,
                    speaker_mode,
                    punctuation,
                    model,
                    num_speakers,
                    max_speakers,
                ),
            )
            for _ in range(parallel)
        ]
        results = []
        for f in as_completed(futures):
            results.append(f.result())
        return results


def _print_stage_timing(stage_timing: dict):
    print(f"\n=== STAGE TIMING ===")
    total = sum(v for v in stage_timing.values() if isinstance(v, (int, float)))
    for stage, secs in sorted(stage_timing.items()):
        pct = (secs / total * 100) if total > 0 else 0
        print(f"  {stage:25s}: {secs:6.2f}s ({pct:4.1f}%)")
    print(f"  {'TOTAL':25s}: {total:6.2f}s")


def _collect_quality_warnings(diar: dict, segments: list) -> List[str]:
    warnings_out: List[str] = []
    audio_profile = diar.get("audio_profile") or {}
    text_preservation = diar.get("text_preservation") or {}
    candidate_scores = diar.get("candidate_scores") or []

    speech_ratio = audio_profile.get("speech_ratio")
    if isinstance(speech_ratio, (int, float)) and speech_ratio < 0.04:
        warnings_out.append("low_speech_coverage")

    if text_preservation and not text_preservation.get("ok", True):
        warnings_out.append("text_loss_detected")

    speakers = _count_unique_speakers(segments)
    if segments and len(speakers) <= 1:
        warnings_out.append("single_speaker_only")

    selected = next((c for c in candidate_scores if c.get("selected")), None)
    if selected:
        switches = float((selected.get("metrics") or {}).get("switches_per_min", 0.0))
        if switches > 40.0:
            warnings_out.append("too_many_ping_pong_switches")

    long_segments = 0
    for seg in segments or []:
        dur = float(seg.get("end", 0.0)) - float(seg.get("start", 0.0))
        if dur > 30.0:
            long_segments += 1
    if long_segments > 0:
        warnings_out.append("too_long_segments")

    return warnings_out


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

    parallel = args.parallel
    if parallel <= 1:
        parallel = 0

    if parallel > 0 and args.compare:
        print(f"\n=== COMPARE: parallel=1 vs parallel={parallel} ===")
        print("Running sequential (1 job)...")
        seq_result = asyncio.run(
            _run_single(
                args.audio_path,
                args.diarization,
                args.speaker_mode,
                args.punctuation,
                model,
                args.num_speakers,
                args.max_speakers,
            )
        )
        seq_elapsed = seq_result["elapsed"]
        seq_ext = seq_result["result"].get("extended_result") or {}
        seq_stages = seq_ext.get("stage_timing") or {}
        seq_wall = seq_elapsed
        seq_rt = (
            seq_result["result"].get("duration_seconds", 0) / seq_elapsed
            if seq_result["result"].get("duration_seconds")
            else None
        )

        print(f"\n--- Sequential (1 job) ---")
        print(f"  wall_time: {seq_wall:.1f}s")
        if seq_rt:
            print(f"  RTF:       {seq_rt:.3f}")
        _print_stage_timing(seq_stages)

        print(f"\nRunning parallel ({parallel} jobs)...")
        para_results = _run_parallel(
            args.audio_path,
            args.diarization,
            args.speaker_mode,
            args.punctuation,
            model,
            args.num_speakers,
            args.max_speakers,
            parallel,
        )

        para_elapseds = [r["elapsed"] for r in para_results]
        para_wall = max(para_elapseds)
        para_avg = sum(para_elapseds) / len(para_elapseds)
        para_ext = para_results[0]["result"].get("extended_result") or {}
        para_stages = para_ext.get("stage_timing") or {}
        para_duration = para_results[0]["result"].get("duration_seconds")
        para_rt = para_duration / para_wall if para_duration else None

        print(f"\n--- Parallel ({parallel} jobs) ---")
        print(f"  wall_time (max): {para_wall:.1f}s")
        print(f"  wall_time (avg): {para_avg:.1f}s")
        print(f"  throughput:       {parallel / para_wall:.2f} jobs/s")
        if para_rt:
            print(f"  RTF:              {para_rt:.3f}")
        _print_stage_timing(para_stages)

        speedup = seq_wall / para_wall if para_wall > 0 else 0
        print(f"\n=== COMPARISON ===")
        print(f"  Speedup (wall):  {speedup:.2f}x")
        print(f"  Throughput gain: {(parallel / seq_wall * para_wall):.2f}x")
        sys.exit(0)

    if parallel > 0:
        print(f"\n=== PARALLEL BENCHMARK (N={parallel}) ===")
        results = _run_parallel(
            args.audio_path,
            args.diarization,
            args.speaker_mode,
            args.punctuation,
            model,
            args.num_speakers,
            args.max_speakers,
            parallel,
        )
        elapseds = [r["elapsed"] for r in results]
        wall = max(elapseds)
        avg = sum(elapseds) / len(elapseds)
        throughput = parallel / wall if wall > 0 else 0
        ext = results[0]["result"].get("extended_result") or {}
        diar = ext.get("diarization") or {}
        segs = ext.get("segments") or []
        duration = results[0]["result"].get("duration_seconds")

        print(f"  wall_time (max): {wall:.1f}s")
        print(f"  wall_time (avg): {avg:.1f}s")
        print(f"  throughput:       {throughput:.2f} jobs/s")
        print(f"  duration:         {duration}s")
        if duration:
            print(f"  RTF:              {duration / wall:.3f}")
        _print_stage_timing(ext.get("stage_timing") or {})

        print(f"\n=== DIARIZATION ===")
        print(f"  profile:         {diar.get('profile', '?')}")
        print(f"  backend:         {diar.get('backend', '?')}")
        print(f"  selected:        {diar.get('selected_backend', '?')}")
        print(f"  pipeline:        {diar.get('pipeline', '?')}")
        print(f"  diar_segs:       {diar.get('diarization_segments_count', 0)}")
        print(f"  assigned_segs:   {diar.get('assigned_segments_count', 0)}")
        print(f"  exclusive:       {diar.get('exclusive_diarization_used', False)}")

        if segs:
            speakers = _count_unique_speakers(segs)
            print(f"\n=== SPEAKERS ({len(speakers)}) ===")
            stats = _speaker_stats(segs)
            for sid in sorted(stats.keys()):
                cnt, dur = stats[sid]
                print(f"  SPEAKER {sid}: {cnt} turns, {_fmt_dur(dur)}")
            turns_list = [s for s in segs if "speaker_id" in s]
            changes = sum(
                1
                for i in range(len(turns_list) - 1)
                if turns_list[i].get("speaker_id")
                != turns_list[i + 1].get("speaker_id")
            )
            print(f"  speaker_changes: {changes}")
        sys.exit(0)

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

    stage_timing = ext.get("stage_timing") or {}
    if stage_timing:
        _print_stage_timing(stage_timing)

    print(f"\n=== DIARIZATION ===")
    print(f"  profile:         {diar.get('profile', '?')}")
    print(f"  backend:         {diar.get('backend', '?')}")
    print(f"  selected:        {diar.get('selected_backend', '?')}")
    print(f"  pipeline:        {diar.get('pipeline', '?')}")
    print(f"  diar_segs:       {diar.get('diarization_segments_count', 0)}")
    print(f"  assigned_segs:   {diar.get('assigned_segments_count', 0)}")
    print(f"  exclusive:       {diar.get('exclusive_diarization_used', False)}")
    print(f"  channel_mode:    {diar.get('channel_mode', '?')}")
    vad_diag = diar.get("vad") or {}
    if vad_diag:
        print(
            f"  vad:             ratio={vad_diag.get('speech_ratio', '?')} thr={vad_diag.get('threshold_used', '?')}"
        )
    if diar.get("fallback_reason"):
        print(f"  fallback:       {diar.get('fallback_reason')[:80]}")

    quality_warnings = _collect_quality_warnings(diar, segs)
    if quality_warnings:
        print(f"  warnings:       {', '.join(quality_warnings)}")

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

    if not args.json:
        speaker_text = ext.get("speaker_text") or ""
        if speaker_text:
            lines = speaker_text.strip().split("\n")
            print(f"\n=== SPEAKER TEXT ({len(lines)} lines) ===")
            for line in lines:
                print(f"  {line}")
        else:
            print(f"\n=== SPEAKER TEXT === (empty)")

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
                    "selected_backend": diar.get("selected_backend"),
                    "pipeline": diar.get("pipeline"),
                    "diar_segs": diar.get("diarization_segments_count", 0),
                    "assigned_segs": diar.get("assigned_segments_count", 0),
                    "speakers": len(_count_unique_speakers(segs)),
                    "turns": len(segs),
                    "stage_timing": {k: round(v, 3) for k, v in stage_timing.items()},
                    "text_preservation": diar.get("text_preservation", {}),
                    "vad": diar.get("vad", {}),
                    "audio_profile": diar.get("audio_profile", {}),
                    "candidate_scores": diar.get("candidate_scores", []),
                    "warnings": quality_warnings,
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
