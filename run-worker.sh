#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$SCRIPT_DIR/worker"

cd "$WORKER_DIR"

VENV_DIR=".venv"

echo "======================================="
echo " Giga-Vox Worker — Local Run (venv)    "
echo "======================================="

if [ ! -d "$VENV_DIR" ]; then
  echo "-> Creating virtual environment..."
  python3 -m venv "$VENV_DIR"
fi

echo "-> Activating virtual environment..."
# shellcheck disable=SC1091
source "$VENV_DIR/bin/activate"

HASH_FILE="$VENV_DIR/.requirements.hash"
CURRENT_HASH=$(md5sum requirements.txt | cut -d' ' -f1)

if [ ! -f "$HASH_FILE" ] || [ "$(cat "$HASH_FILE")" != "$CURRENT_HASH" ]; then
  echo "-> Installing / updating dependencies (changes detected)..."
  pip install --quiet --upgrade pip
  pip install --quiet -r requirements.txt
  echo "$CURRENT_HASH" > "$HASH_FILE"
else
  echo "-> Dependencies are up to date (no changes in requirements.txt)."
fi

if [ -f .env ]; then
  echo "-> .env file found, worker will load it automatically"
else
  echo "!!"
  echo "!! No .env file found in $WORKER_DIR"
  echo "!! Create worker/.env with the following variables:"
  echo "!!"
  echo "!!   MASTER_WS_URL=http://localhost:3000"
  echo "!!   NODE_TOKEN=change_me_node_secret"
  echo "!!   NODE_ID=worker-local-1"
  echo "!!   LOG_LEVEL=INFO"
  echo "!!"
fi

echo ""
echo "-> Starting worker (main.py)..."
echo "   Press Ctrl+C to stop"
echo ""

python main.py
