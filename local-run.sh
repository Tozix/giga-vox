#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

trap 'kill 0' EXIT

echo "========================================="
echo " Starting Giga-Vox Local Dev Environment "
echo "========================================="

echo "-> Starting Master Node (NestJS 12 / Node 24)..."
(cd backend && npm run dev) &

echo "-> Starting Frontend (React 19 + Vite 8)..."
(cd frontend && npm run dev) &

# Optional: start a local Go CPU worker if --worker flag is passed
if [[ "${1:-}" == "--worker" ]]; then
  echo "-> Starting Go CPU Worker Node..."
  bash ./run-worker.sh &
fi

echo ""
echo "======================================"
echo "  Development environment started!"
echo "  Master API: http://localhost:3000"
echo "  Worker WS:  ws://localhost:3000/ws/node"
echo "  Swagger:    http://localhost:3000/api/docs"
echo "  Frontend:   http://localhost:5173"
if [[ "${1:-}" == "--worker" ]]; then
  echo "  Worker:     Go CPU worker running in background"
fi
echo "  Press Ctrl+C to stop all processes"
echo "======================================"
echo ""

wait
