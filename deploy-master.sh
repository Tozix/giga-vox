#!/bin/bash

echo "========================================="
echo " Deploying Giga-Vox Master Node (Docker) "
echo "========================================="

# Поднимаем контейнеры в фоновом режиме с пересборкой
docker-compose up -d --build

echo ""
echo "Master Node successfully deployed and running in background!"
echo "You can check logs using: docker-compose logs -f master"
