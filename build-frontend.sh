#!/bin/bash

# Имя образа
image_name="${IMAGE_NAME:-gigavox/frontend}"

# Имя контейнера для копирования артефактов
container_name="gigavox_frontend_build"

# Куда копировать результат на хосте
output_dir="${OUTPUT_DIR:-/var/www/vox.agent-lia.ru}"

set -e
cd "$(dirname "$0")"

if [ ! -f ./frontend/.env ]; then
  echo "Нет frontend/.env — переменные Vite (VITE_API_URL и т.д.) берутся оттуда."
  echo "Скопируй: cp frontend/env.example frontend/.env и отредактируй."
  exit 1
fi

echo "========================================="
echo " Giga-Vox Frontend — production build"
echo "========================================="
echo " Image:   $image_name"
echo " Output:  $output_dir"
echo " Config:  frontend/.env"
echo "========================================="

# Собираем образ (Vite подхватит frontend/.env из контекста сборки)
docker build --no-cache -t "$image_name" -f ./frontend/Dockerfile ./frontend/.

# Создаём контейнер (он сразу завершится из-за CMD ["true"])
docker create --name "$container_name" "$image_name"

# Копируем собранные файлы на хост
mkdir -p "$output_dir"
docker cp "$container_name:/app/dist/." "$output_dir"

# Удаляем контейнер
docker rm "$container_name"

echo ""
echo "Готово. Статика в $output_dir"
