#!/bin/bash

echo "========================================="
echo " Deploying Giga-Vox Worker Node (Docker) "
echo "========================================="

# Поднимаем воркер в фоновом режиме с пересборкой
docker-compose -f docker-compose.worker.yml up -d --build

echo ""
echo "Worker Node successfully deployed and running in background!"
echo "You can check logs using: docker-compose -f docker-compose.worker.yml logs -f worker"
