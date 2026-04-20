#!/usr/bin/env python3
"""Grid search for optimal diarization parameters on test_audio/9.mp3."""

from __future__ import annotations

import os
import re
import subprocess
from typing import Optional

AUDIO = "test_audio/9.mp3"
NUM_SPEAKERS = 2
WORKER_DIR = "/home/tozix/dev/giga-vox/worker"


def run_test(
    threshold: float,
    min_silence_ms: int,
    min_speech_ms: int,
    merge_gap_sec: float,
    min_seg_sec: float,
    worker_merge_gap_ms: int,
    worker_min_turn_ms: int,
) -> dict:
    env = os.environ.copy()
    env.update(
        {
            "DIARIZATION_VAD_THRESHOLD": str(threshold),
            "DIARIZATION_VAD_MIN_SILENCE_MS": str(min_silence_ms),
            "DIARIZATION_VAD_MIN_SPEECH_MS": str(min_speech_ms),
            "DIARIZATION_MERGE_GAP_SEC": str(merge_gap_sec),
            "DIARIZATION_MIN_SEGMENT_SEC": str(min_seg_sec),
            "DIARIZATION_WORKER_MERGE_GAP_MS": str(worker_merge_gap_ms),
            "DIARIZATION_WORKER_MIN_TURN_MS": str(worker_min_turn_ms),
        }
    )

    python_bin = os.path.join(WORKER_DIR, ".venv", "bin", "python")

    result = subprocess.run(
        [
            python_bin,
            "scripts/run_transcription_test.py",
            AUDIO,
            "--diarization",
            "--num-speakers",
            str(NUM_SPEAKERS),
        ],
        capture_output=True,
        text=True,
        env=env,
        cwd=WORKER_DIR,
    )
    output = result.stdout + result.stderr

    search_in = output[-4000:]

    def extract(pattern: str) -> Optional[str]:
        m = re.search(pattern, search_in)
        return m.group(1) if m else None

    speakers = extract(r"SPEAKERS \((\d+)\)")
    diar_segs = extract(r"diar_segs:\s+(\d+)")
    assigned_segs = extract(r"assigned_segs:\s+(\d+)")
    speaker_changes = extract(r"speaker_changes:\s+(\d+)")
    rtf = extract(r"RTF:\s+([\d.]+)")
    diar_time = extract(r"diar_time:\s+~([\d.]+)")

    turn_lines: list[str] = []
    in_speaker_text = False
    for line in output.splitlines():
        if "=== SPEAKER TEXT" in line:
            in_speaker_text = True
            continue
        if in_speaker_text:
            if line.startswith("==="):
                break
            if line.strip():
                turn_lines.append(line.strip())

    score = 0
    notes: list[str] = []

    n_speakers = int(speakers or 0)
    n_changes = int(speaker_changes or 0)
    n_diar_segs = int(diar_segs or 0)

    if n_speakers == 2:
        score += 50
    else:
        notes.append(f"WRONG speakers={n_speakers}")

    if n_changes >= 7:
        score += 25
    elif n_changes >= 5:
        score += 10
    else:
        notes.append(f"few changes={n_changes}")

    if n_diar_segs >= 8:
        score += 25
    elif n_diar_segs >= 5:
        score += 10
    else:
        notes.append(f"few diar_segs={n_diar_segs}")

    sp2_turns = [l for l in turn_lines if l.startswith("SPEAKER 2:")]
    sp2_text = " ".join([l[len("SPEAKER 2: ") :] for l in sp2_turns])
    if len(sp2_turns) >= 3 and len(sp2_text) > 20:
        score += 10
    elif len(sp2_turns) >= 2:
        score += 5
    else:
        notes.append(f"SP2 broken: turns={len(sp2_turns)} text='{sp2_text[:50]}'")

    ok = n_speakers == 2 and n_changes >= 7 and n_diar_segs >= 8

    return {
        "params": {
            "threshold": threshold,
            "min_silence_ms": min_silence_ms,
            "min_speech_ms": min_speech_ms,
            "merge_gap_sec": merge_gap_sec,
            "min_seg_sec": min_seg_sec,
            "worker_merge_gap_ms": worker_merge_gap_ms,
            "worker_min_turn_ms": worker_min_turn_ms,
        },
        "metrics": {
            "speakers": n_speakers,
            "diar_segs": n_diar_segs,
            "assigned_segs": int(assigned_segs or 0),
            "speaker_changes": n_changes,
            "rtf": float(rtf or 0),
            "diar_time": float(diar_time or 0),
            "sp2_turns": len(sp2_turns),
            "score": score,
        },
        "notes": notes,
        "ok": ok,
        "output": output[-500:],
    }


GRID = [
    # (threshold, min_silence_ms, min_speech_ms, merge_gap_sec, min_seg_sec)
    (0.40, 50, 100, 1.5, 0.30),
    (0.35, 50, 100, 1.5, 0.30),
    (0.45, 50, 100, 1.5, 0.30),
    (0.50, 50, 100, 1.5, 0.30),
    (0.55, 50, 100, 1.5, 0.30),
    (0.40, 30, 100, 1.5, 0.30),
    (0.40, 100, 100, 1.5, 0.30),
    (0.40, 50, 100, 1.0, 0.30),
    (0.40, 50, 100, 2.0, 0.30),
    (0.40, 50, 100, 1.5, 0.20),
    (0.40, 50, 100, 1.5, 0.50),
    (0.40, 30, 100, 1.0, 0.20),
    (0.40, 30, 100, 2.0, 0.50),
    (0.45, 30, 100, 1.5, 0.30),
    (0.45, 100, 100, 1.5, 0.30),
    (0.35, 30, 100, 1.5, 0.30),
    (0.35, 30, 100, 1.0, 0.20),
    (0.35, 50, 100, 1.0, 0.20),
    (0.45, 50, 100, 1.0, 0.20),
    (0.45, 50, 100, 2.0, 0.50),
    (0.35, 100, 100, 1.5, 0.30),
    (0.50, 50, 100, 1.0, 0.20),
    (0.50, 50, 100, 2.0, 0.50),
    (0.50, 30, 100, 1.5, 0.30),
    (0.55, 50, 100, 1.0, 0.20),
    (0.55, 50, 100, 2.0, 0.50),
]

WORKER_FIXED = {"worker_merge_gap_ms": 500, "worker_min_turn_ms": 300}


def main():
    results = []
    for i, (
        threshold,
        min_silence_ms,
        min_speech_ms,
        merge_gap_sec,
        min_seg_sec,
    ) in enumerate(GRID):
        print(
            f"[{i + 1}/{len(GRID)}] threshold={threshold}, min_silence={min_silence_ms}, "
            f"min_speech={min_speech_ms}, merge_gap={merge_gap_sec}, min_seg={min_seg_sec}",
            flush=True,
        )
        r = run_test(
            threshold,
            min_silence_ms,
            min_speech_ms,
            merge_gap_sec,
            min_seg_sec,
            WORKER_FIXED["worker_merge_gap_ms"],
            WORKER_FIXED["worker_min_turn_ms"],
        )
        m = r["metrics"]
        status = "OK" if r["ok"] else "NG"
        print(
            f"  [{status}] score={m['score']} speakers={m['speakers']} "
            f"changes={m['speaker_changes']} diar_segs={m['diar_segs']} "
            f"sp2_turns={m['sp2_turns']} | {r['notes']}",
            flush=True,
        )
        results.append(r)

    print("\n" + "=" * 80)
    print("TOP RESULTS (sorted by score desc):")
    sorted_results = sorted(results, key=lambda x: -x["metrics"]["score"])
    for r in sorted_results[:10]:
        p = r["params"]
        m = r["metrics"]
        print(
            f"  score={m['score']} threshold={p['threshold']} min_silence={p['min_silence_ms']} "
            f"min_speech={p['min_speech_ms']} merge_gap={p['merge_gap_sec']} min_seg={p['min_seg_sec']} | "
            f"speakers={m['speakers']} changes={m['speaker_changes']} "
            f"diar_segs={m['diar_segs']} sp2_turns={m['sp2_turns']} | {r['notes']}"
        )


if __name__ == "__main__":
    main()
