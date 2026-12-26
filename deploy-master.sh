#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "========================================="
echo " Deploying Giga-Vox Master Node (Docker) "
echo "========================================="

if [ ! -f .env ]; then
  echo "ERROR: Root .env file not found." >&2
  echo "Copy template first: cp .env.example .env and set POSTGRES_PASSWORD, JWT_SECRET, NODE_TOKEN, ADMIN_PASSWORD." >&2
  exit 1
fi

docker compose up -d --build

echo ""
echo "Master Node successfully deployed and running in background!"
echo "Check health: curl -fsS http://127.0.0.1:${MASTER_HOST_PORT:-4545}/api/health"
echo "Check logs:   docker compose logs -f master"
