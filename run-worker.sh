#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$SCRIPT_DIR/worker"

cd "$WORKER_DIR"

echo "============================================"
echo " Giga-Vox Go CPU Worker — Local Run         "
echo "============================================"

if ! command -v go >/dev/null 2>&1; then
  echo "ERROR: Go 1.26+ is required to run the worker locally." >&2
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ERROR: ffmpeg is required in PATH for audio conversion." >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "!!"
  echo "!! No .env file found in $WORKER_DIR"
  echo "!! Copy worker/.env.example to worker/.env and set at least:"
  echo "!!"
  echo "!!   MASTER_WS_URL=ws://localhost:3000/ws/node"
  echo "!!   NODE_TOKEN=<same secret as backend NODE_TOKEN>"
  echo "!!   NODE_ID=worker-local-1"
  echo "!!   ENVIRONMENT=development"
  echo "!!"
fi

export MODELS_DIR="${MODELS_DIR:-$WORKER_DIR/models}"
export VOICEPRINT_DIR="${VOICEPRINT_DIR:-$WORKER_DIR/voiceprints}"
mkdir -p "$MODELS_DIR" "$VOICEPRINT_DIR"

BUILD_TAGS=()
DOWNLOAD_FLAGS=(--dir "$MODELS_DIR")
if [ "${ENABLE_DIARIZATION:-false}" = "true" ]; then
  BUILD_TAGS=(-tags diarization)
  DOWNLOAD_FLAGS+=(--diarization)
fi

if [ ! -f "$MODELS_DIR/silero_vad.onnx" ] || [ -z "$(find "$MODELS_DIR" -maxdepth 2 -name '*encoder*.onnx' -print -quit 2>/dev/null)" ]; then
  echo "-> Models not found in $MODELS_DIR; building and running download-models..."
  CGO_ENABLED=0 go build -o "$WORKER_DIR/download-models" ./cmd/download-models
  "$WORKER_DIR/download-models" "${DOWNLOAD_FLAGS[@]}"
fi

echo "-> Building Go worker binary (CGO_ENABLED=1 ${BUILD_TAGS[*]:-})..."
CGO_ENABLED=1 go build "${BUILD_TAGS[@]}" -o "$WORKER_DIR/worker" ./cmd/worker

# Resolve sherpa-onnx shared libraries from Go module cache on Linux
if [ "$(uname -s)" = "Linux" ]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64)  LIB_TRIPLE="x86_64-unknown-linux-gnu" ;;
    aarch64|arm64) LIB_TRIPLE="aarch64-unknown-linux-gnu" ;;
    *) LIB_TRIPLE="" ;;
  esac
  if [ -n "$LIB_TRIPLE" ]; then
    SHERPA_MOD_DIR="$(go list -m -f '{{.Dir}}' github.com/k2-fsa/sherpa-onnx-go-linux/v2 2>/dev/null || true)"
    if [ -n "$SHERPA_MOD_DIR" ] && [ -d "$SHERPA_MOD_DIR/lib/$LIB_TRIPLE" ]; then
      export LD_LIBRARY_PATH="$SHERPA_MOD_DIR/lib/$LIB_TRIPLE:${LD_LIBRARY_PATH:-}"
    fi
  fi
fi

echo ""
echo "-> Starting Giga-Vox Go CPU worker..."
echo "   Press Ctrl+C to stop"
echo ""

exec "$WORKER_DIR/worker"
