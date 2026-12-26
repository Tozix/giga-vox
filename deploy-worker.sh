#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=================================================="
echo " Deploying Giga-Vox Go CPU Worker Node (Docker)   "
echo "=================================================="

ENV_FILE_ARGS=()
if [ -f ./worker/.env ]; then
  ENV_FILE_ARGS=(--env-file ./worker/.env)
else
  echo "WARNING: ./worker/.env not found. Copy ./worker/.env.example to ./worker/.env and configure MASTER_WS_URL and NODE_TOKEN." >&2
fi

if docker compose "${ENV_FILE_ARGS[@]}" -f docker-compose.worker.yml up -d --build; then
  echo ""
  echo "Worker Node successfully deployed and running in background!"
  echo "Check logs: docker compose --env-file ./worker/.env -f docker-compose.worker.yml logs -f worker"
else
  echo ""
  echo "Deploy failed. Check the output above and retry after fixing the errors." >&2
  exit 1
fi
