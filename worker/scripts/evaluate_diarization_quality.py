#!/usr/bin/env python3
"""Оценка качества диаризации на эталонной выборке звонков.

Скрипт запускает штатный `run_transcription_test.py --json` в отдельном процессе,
чтобы честно проверять разные backend/preprocessing комбинации через env-переменные.
Эталон хранится на уровне фраз: это дешевле, чем полная word-level разметка, но уже
ловит основные регрессии — схлопывание реплик, перепутанные спикеры и дробление
длинных консультаций.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Iterable, Optional


WORKER_DIR = Path(__file__).resolve().parent.parent
DEFAULT_GOLDEN = WORKER_DIR / "test_data" / "diarization_golden.json"
DEFAULT_AUDIO_DIR = Path("/tmp/kilo/giga-vox-diarization")


@dataclass
class PhraseMatch:
    phrase: str
    speaker: str
    score: float
    start: float
    end: float
    text: str
    mixed: bool


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Оценка качества диаризации на эталонных фрагментах.",
    )
    parser.add_argument("--golden", type=Path, default=DEFAULT_GOLDEN)
    parser.add_argument("--audio-dir", type=Path, default=DEFAULT_AUDIO_DIR)
    parser.add_argument("--download", action="store_true", help="Скачать аудио, если файла нет")
    parser.add_argument(
        "--records",
        type=str,
        default="",
        help="Список record_id через запятую. Пусто = все записи.",
    )
    parser.add_argument(
        "--backends",
        type=str,
        default="auto,senko,wespeaker",
        help="Backend-ы через запятую: auto,senko,wespeaker,pyannote_rs,pyannote_audio.",
    )
    parser.add_argument(
        "--preprocessing",
        type=str,
        default="minimal,telephony",
        help="Профили предобработки через запятую.",
    )
    parser.add_argument("--model", type=str, default="")
    parser.add_argument("--limit", type=int, default=0, help="Ограничить число записей")
    parser.add_argument("--fail-under", type=float, default=0.72)
    parser.add_argument(
        "--record-fail-under",
        type=float,
        default=0.72,
        help="Минимальный best-score для каждой отдельной записи.",
    )
    parser.add_argument("--json-out", type=Path, default=None)
    return parser.parse_args()


def normalize_text(text: str) -> str:
    normalized = (text or "").lower().replace("ё", "е")
    normalized = re.sub(r"[^\w\s]+", " ", normalized, flags=re.UNICODE)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized


def split_csv(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


def load_golden(path: Path) -> dict[str, Any]:
    """Загрузить golden-набор из файла или директории с per-call отчётами.

    Файл: исходная схема ``{"version": ..., "records": [...]}``.
    Директория: собирает все ``*.json`` (кроме ``meta.json``) и объединяет.
      - Каждый файл может быть либо отдельным record-объектом
        (``{"record_id": ..., "expectations": [...]}``), либо набором
        ``{"records": [...]}`` (для миграции существующего golden).
      - Опциональный ``meta.json`` задаёт ``version``/``description``.
    Это позволяет добавлять новую запись/компанию ОДНИМ файлом в директории,
    не редактируя единый монолитный JSON и не получая merge-конфликтов.
    """
    if path.is_dir():
        records: list[dict[str, Any]] = []
        meta: dict[str, Any] = {}
        meta_path = path / "meta.json"
        if meta_path.exists():
            with meta_path.open("r", encoding="utf-8") as f:
                meta = json.load(f)
        for fp in sorted(path.glob("*.json")):
            if fp.name == "meta.json":
                continue
            with fp.open("r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("records"), list):
                records.extend(data["records"])
            elif isinstance(data, dict) and data.get("record_id"):
                records.append(data)
            else:
                raise ValueError(
                    f"{fp}: не похоже ни на per-call отчёт (record_id), "
                    "ни на набор {records: [...]}"
                )
        return {
            "version": meta.get("version", 1),
            "description": meta.get(
                "description", f"Compiled from {path}"
            ),
            "records": records,
        }
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def resolve_audio_path(case: dict[str, Any], audio_dir: Path, download: bool) -> Path:
    filename = str(case.get("filename") or f"{case['record_id']}.mp3")
    audio_path = audio_dir / filename
    if audio_path.exists():
        return audio_path

    for candidate in case.get("path_candidates", []):
        candidate_path = Path(candidate)
        if candidate_path.exists():
            return candidate_path

    if not download:
        raise FileNotFoundError(
            f"Аудио не найдено для {case['record_id']}: {audio_path}. "
            "Запустите с --download или положите файл в audio-dir."
        )

    audio_dir.mkdir(parents=True, exist_ok=True)
    url = case.get("audio_url")
    if not url:
        raise FileNotFoundError(f"Нет audio_url для {case['record_id']}")
    print(f"Скачиваю {case['record_id']} -> {audio_path}", flush=True)
    urllib.request.urlretrieve(str(url), audio_path)
    return audio_path


def extract_json(stdout: str) -> dict[str, Any]:
    marker = "=== JSON ==="
    if marker not in stdout:
        raise ValueError("run_transcription_test.py не вернул JSON-блок")
    payload = stdout.rsplit(marker, 1)[1].strip()
    decoder = json.JSONDecoder()
    parsed, _ = decoder.raw_decode(payload)
    return parsed


def run_case(
    audio_path: Path,
    backend: str,
    preprocessing: str,
    model: str,
) -> tuple[dict[str, Any], float]:
    env = os.environ.copy()
    env.update(
        {
            "DIARIZATION_BACKEND": backend,
            "PREPROCESSING_PROFILE": preprocessing,
            "ROLE_LABELING_MODE": "callcenter",
            "LOG_LEVEL": env.get("LOG_LEVEL", "WARN"),
        }
    )
    if backend == "auto":
        env["DIARIZATION_BACKEND"] = "auto"
        env.setdefault("DIARIZATION_PROFILE", "accuracy_cpu")

    python_bin = WORKER_DIR / ".venv" / "bin" / "python"
    if not python_bin.exists():
        python_bin = Path(sys.executable)

    cmd = [
        str(python_bin),
        "scripts/run_transcription_test.py",
        str(audio_path),
        "--diarization",
        "--speaker-mode",
        "fixed_2",
        "--num-speakers",
        "2",
        "--json",
        "--no-check-speakers",
    ]
    if model:
        cmd.extend(["--model", model])

    started = time.perf_counter()
    result = subprocess.run(
        cmd,
        cwd=WORKER_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=1200,
        check=False,
    )
    elapsed = time.perf_counter() - started
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout)[-4000:])
    return extract_json(result.stdout), elapsed


def iter_windows(segments: list[dict[str, Any]], max_window: int = 3) -> Iterable[dict[str, Any]]:
    for idx in range(len(segments)):
        for size in range(1, max_window + 1):
            window = segments[idx : idx + size]
            if len(window) != size:
                continue
            speakers = {str(seg.get("speaker") or "").strip() for seg in window}
            yield {
                "text": " ".join(str(seg.get("text") or "") for seg in window),
                "speaker": next(iter(speakers)) if len(speakers) == 1 else "__mixed__",
                "start": float(window[0].get("start", 0.0)),
                "end": float(window[-1].get("end", 0.0)),
            }


def phrase_score(phrase: str, text: str) -> float:
    n_phrase = normalize_text(phrase)
    n_text = normalize_text(text)
    if not n_phrase or not n_text:
        return 0.0
    if n_phrase in n_text:
        return 1.0

    phrase_tokens = n_phrase.split()
    text_tokens = set(n_text.split())
    coverage = sum(1 for token in phrase_tokens if token in text_tokens) / max(
        len(phrase_tokens),
        1,
    )
    ratio = SequenceMatcher(None, n_phrase, n_text).ratio()
    return max(ratio, coverage * 0.92)


def find_phrase(
    segments: list[dict[str, Any]],
    phrase: str,
    threshold: float = 0.72,
) -> Optional[PhraseMatch]:
    best: Optional[PhraseMatch] = None
    for window in iter_windows(segments):
        score = phrase_score(phrase, str(window["text"]))
        mixed = str(window["speaker"]) == "__mixed__"
        duration = float(window["end"]) - float(window["start"])
        best_duration = (best.end - best.start) if best is not None else 0.0
        better = best is None or score > best.score + 1e-6
        if best is not None and abs(score - best.score) <= 1e-6:
            better = (best.mixed and not mixed) or (
                best.mixed == mixed and duration < best_duration
            )
        if better:
            best = PhraseMatch(
                phrase=phrase,
                speaker=str(window["speaker"]),
                score=score,
                start=float(window["start"]),
                end=float(window["end"]),
                text=str(window["text"]),
                mixed=mixed,
            )
    if best is None or best.score < threshold:
        return None
    return best


def evaluate_expectation(
    expectation: dict[str, Any],
    segments: list[dict[str, Any]],
) -> dict[str, Any]:
    kind = str(expectation.get("type", "contains"))
    threshold = float(expectation.get("threshold", 0.72))

    if kind == "contains":
        phrase = str(expectation["phrase"])
        match = find_phrase(segments, phrase, threshold)
        return {
            "ok": match is not None,
            "type": kind,
            "phrase": phrase,
            "score": round(match.score, 3) if match else 0.0,
            "speaker": match.speaker if match else None,
        }

    if kind == "absent":
        # Inverse of "contains": the phrase MUST NOT appear in the transcript.
        # Used to guard against ASR hallucinations / wrong substitutions
        # (e.g. «Пиздец» вместо «везде»). Use a high threshold (~0.85) so only a
        # confident match counts as present.
        phrase = str(expectation["phrase"])
        match = find_phrase(segments, phrase, threshold)
        return {
            "ok": match is None,
            "type": kind,
            "phrase": phrase,
            "score": round(match.score, 3) if match else 0.0,
            "speaker": match.speaker if match else None,
        }

    if kind in {"same_speaker", "different_speaker", "monologue"}:
        phrases = [str(p) for p in expectation.get("phrases", [])]
        matches = [find_phrase(segments, phrase, threshold) for phrase in phrases]
        found = [match for match in matches if match is not None]
        min_found = int(expectation.get("min_found", len(phrases)))
        speakers = [match.speaker for match in found if match.speaker != "__mixed__"]
        dominant = max((speakers.count(speaker) for speaker in set(speakers)), default=0)
        same_ratio = dominant / max(len(speakers), 1)
        if kind == "same_speaker":
            ok = len(found) >= min_found and len(set(speakers)) == 1
        elif kind == "different_speaker":
            ok = len(found) >= min_found and len(set(speakers)) >= 2
        else:
            ok = len(found) >= min_found and same_ratio >= float(
                expectation.get("min_same_ratio", 0.78)
            )
        return {
            "ok": ok,
            "type": kind,
            "found": len(found),
            "expected": len(phrases),
            "speakers": speakers,
            "same_ratio": round(same_ratio, 3),
        }

    if kind == "role_sequence":
        role_to_speaker: dict[str, str] = {}
        item_results = []
        ok_count = 0
        for item in expectation.get("items", []):
            phrase = str(item["phrase"])
            role = str(item["role"])
            match = find_phrase(segments, phrase, threshold)
            item_ok = False
            if match is not None and match.speaker != "__mixed__":
                assigned = role_to_speaker.setdefault(role, match.speaker)
                item_ok = assigned == match.speaker
                for other_role, other_speaker in role_to_speaker.items():
                    if other_role != role and other_speaker == match.speaker:
                        item_ok = False
            if item_ok:
                ok_count += 1
            item_results.append(
                {
                    "phrase": phrase,
                    "role": role,
                    "ok": item_ok,
                    "speaker": match.speaker if match else None,
                    "score": round(match.score, 3) if match else 0.0,
                }
            )
        min_ok = int(expectation.get("min_ok", len(item_results)))
        return {
            "ok": ok_count >= min_ok,
            "type": kind,
            "ok_count": ok_count,
            "expected": len(item_results),
            "role_to_speaker": role_to_speaker,
            "items": item_results,
        }

    raise ValueError(f"Неизвестный тип expectation: {kind}")


def evaluate_result(case: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    segments = result.get("segments") or []
    speaker_stats = result.get("speaker_stats") or {}
    speakers = int(result.get("speakers") or len(speaker_stats))
    changes = 0
    prev_speaker = None
    for segment in segments:
        speaker = segment.get("speaker")
        if prev_speaker is not None and speaker != prev_speaker:
            changes += 1
        prev_speaker = speaker

    checks: list[dict[str, Any]] = []
    expected_speakers = int(case.get("expected_speakers", 2))
    checks.append(
        {
            "ok": speakers == expected_speakers,
            "type": "speaker_count",
            "actual": speakers,
            "expected": expected_speakers,
        }
    )
    if "min_speaker_changes" in case:
        checks.append(
            {
                "ok": changes >= int(case["min_speaker_changes"]),
                "type": "min_speaker_changes",
                "actual": changes,
                "expected": int(case["min_speaker_changes"]),
            }
        )
    if "max_speaker_changes" in case:
        checks.append(
            {
                "ok": changes <= int(case["max_speaker_changes"]),
                "type": "max_speaker_changes",
                "actual": changes,
                "expected": int(case["max_speaker_changes"]),
            }
        )

    for expectation in case.get("expectations", []):
        checks.append(evaluate_expectation(expectation, segments))

    passed = sum(1 for check in checks if check.get("ok"))
    score = passed / max(len(checks), 1)
    return {
        "record_id": case["record_id"],
        "company": case.get("company"),
        "score": round(score, 3),
        "passed": passed,
        "total": len(checks),
        "speakers": speakers,
        "speaker_changes": changes,
        "checks": checks,
    }


def print_run_summary(row: dict[str, Any]) -> None:
    status = "OK" if row["quality"]["score"] >= row["fail_under"] else "NG"
    changes = row["quality"].get("speaker_changes", "?")
    error = row.get("error")
    print(
        f"[{status}] {row['record_id']} backend={row['backend']:<10s} "
        f"prep={row['preprocessing']:<9s} score={row['quality']['score']:.3f} "
        f"checks={row['quality']['passed']}/{row['quality']['total']} "
        f"changes={changes} wall={row['wall_time']:.1f}s"
        + (f" error={error[:180]}" if error else ""),
        flush=True,
    )


def main() -> None:
    args = parse_args()
    golden = load_golden(args.golden)
    selected_records = set(split_csv(args.records))
    cases = golden.get("records", [])
    if selected_records:
        cases = [case for case in cases if case.get("record_id") in selected_records]
    if args.limit > 0:
        cases = cases[: args.limit]

    if not cases:
        print("Нет записей для проверки", file=sys.stderr)
        sys.exit(1)

    rows: list[dict[str, Any]] = []
    for case in cases:
        audio_path = resolve_audio_path(case, args.audio_dir, args.download)
        for backend in split_csv(args.backends):
            for preprocessing in split_csv(args.preprocessing):
                try:
                    result, wall_time = run_case(
                        audio_path=audio_path,
                        backend=backend,
                        preprocessing=preprocessing,
                        model=args.model,
                    )
                    quality = evaluate_result(case, result)
                    row = {
                        "record_id": case["record_id"],
                        "company": case.get("company"),
                        "backend": backend,
                        "selected_backend": result.get("selected_backend") or result.get("backend"),
                        "pipeline": result.get("pipeline"),
                        "preprocessing": preprocessing,
                        "wall_time": round(wall_time, 3),
                        "rtf": result.get("rtf"),
                        "warnings": result.get("warnings", []),
                        "quality": quality,
                        "fail_under": args.fail_under,
                    }
                except Exception as exc:
                    row = {
                        "record_id": case["record_id"],
                        "company": case.get("company"),
                        "backend": backend,
                        "preprocessing": preprocessing,
                        "wall_time": 0.0,
                        "quality": {"score": 0.0, "passed": 0, "total": 1, "checks": []},
                        "error": str(exc)[-1200:],
                        "fail_under": args.fail_under,
                    }
                rows.append(row)
                print_run_summary(row)

    best_by_record: dict[str, dict[str, Any]] = {}
    for row in rows:
        record_id = row["record_id"]
        current = best_by_record.get(record_id)
        if current is None or row["quality"]["score"] > current["quality"]["score"]:
            best_by_record[record_id] = row

    print("\n=== BEST BY RECORD ===")
    for row in best_by_record.values():
        print_run_summary(row)

    average_score = sum(row["quality"]["score"] for row in best_by_record.values()) / max(
        len(best_by_record),
        1,
    )
    print(f"\nСредний best-score: {average_score:.3f}")

    failed_records = [
        row
        for row in best_by_record.values()
        if row["quality"]["score"] < args.record_fail_under
    ]
    if failed_records:
        print("\n=== FAILED RECORDS ===")
        for row in failed_records:
            print_run_summary(row)

    payload = {
        "average_best_score": round(average_score, 3),
        "record_fail_under": args.record_fail_under,
        "failed_records": [row["record_id"] for row in failed_records],
        "runs": rows,
    }
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        with args.json_out.open("w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)

    if average_score < args.fail_under or failed_records:
        sys.exit(2)


if __name__ == "__main__":
    main()
