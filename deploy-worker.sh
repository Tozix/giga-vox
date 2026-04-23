#!/bin/bash

echo "========================================="
echo " Deploying Giga-Vox Worker Node (Docker) "
echo "========================================="

# Поднимаем воркер в фоновом режиме с пересборкой
if docker-compose -f docker-compose.worker.yml up -d --build; then
  echo ""
  echo "Worker Node successfully deployed and running in background!"
  echo "You can check logs using: docker-compose -f docker-compose.worker.yml logs -f worker"
else
  echo ""
  echo "Deploy failed. Проверьте вывод выше и повторите после исправления ошибок." >&2
  exit 1
fi
