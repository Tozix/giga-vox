#!/usr/bin/env bash
set -euo pipefail

image_name="${IMAGE_NAME:-gigavox/frontend}"
container_name="gigavox_frontend_build_$$"
output_dir="${OUTPUT_DIR:-/var/www/vox.agent-lia.ru}"

cd "$(dirname "$0")"

if [ ! -f ./frontend/.env ]; then
  echo "Нет frontend/.env — переменные Vite (VITE_API_URL и т.д.) берутся оттуда." >&2
  echo "Скопируйте: cp frontend/env.example frontend/.env и отредактируйте." >&2
  exit 1
fi

cleanup() {
  docker rm -f "$container_name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "========================================="
echo " Giga-Vox Frontend — production build"
echo "========================================="
echo " Image:   $image_name (Node 24 + Vite 8)"
echo " Output:  $output_dir"
echo " Config:  frontend/.env"
echo "========================================="

# Собираем multi-stage образ (Vite подхватит frontend/.env из контекста сборки)
docker build --no-cache -t "$image_name" -f ./frontend/Dockerfile ./frontend

# Создаём временный контейнер из stage artifacts (CMD ["true"])
docker create --name "$container_name" "$image_name" >/dev/null

# Копируем собранную статику на хост
mkdir -p "$output_dir"
docker cp "$container_name:/app/dist/." "$output_dir"

echo ""
echo "Готово. Статика в $output_dir"
