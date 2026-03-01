#!/bin/bash
set -euo pipefail

trap "kill 0" EXIT

echo "========================================="
echo " Starting Giga-Vox Local Dev Environment "
echo "========================================="

echo "-> Starting Master Node (NestJS)..."
cd backend || exit
npm run dev &
cd ..

echo "-> Starting Frontend (Vite)..."
cd frontend || exit
npm run dev &
cd ..

# Optional: start a local worker if --worker flag is passed
if [[ "${1:-}" == "--worker" ]]; then
  echo "-> Starting Worker Node (venv)..."
  bash run-worker.sh &
fi

echo ""
echo "======================================"
echo "  Development environment started!"
echo "  Master API: http://localhost:3000"
echo "  Frontend:   http://localhost:5173"
if [[ "${1:-}" == "--worker" ]]; then
  echo "  Worker:     running in background"
fi
echo "  Press Ctrl+C to stop all processes"
echo "======================================"
echo ""

wait
