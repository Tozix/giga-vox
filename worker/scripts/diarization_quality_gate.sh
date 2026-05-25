#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PYTHON_BIN="${WORKER_DIR}/.venv/bin/python"

if [[ ! -x "${PYTHON_BIN}" ]]; then
  PYTHON_BIN="python3"
fi

exec "${PYTHON_BIN}" "${SCRIPT_DIR}/evaluate_diarization_quality.py" \
  --backends "${DIARIZATION_QG_BACKENDS:-senko}" \
  --preprocessing "${DIARIZATION_QG_PREPROCESSING:-minimal}" \
  --fail-under "${DIARIZATION_QG_FAIL_UNDER:-0.95}" \
  --record-fail-under "${DIARIZATION_QG_RECORD_FAIL_UNDER:-0.95}" \
  --json-out "${DIARIZATION_QG_JSON_OUT:-/tmp/kilo/giga-vox-diarization/quality-gate.json}" \
  "$@"
