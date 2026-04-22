#!/bin/bash

set -e

echo "==============================================="
echo " Deploying Giga-Vox GPU Worker Node (Docker) "
echo "==============================================="

docker-compose -f docker-compose.worker.gpu.yml up -d --build worker-gpu

echo ""
echo "GPU Worker successfully deployed and running in background!"
echo "You can check logs using: docker-compose -f docker-compose.worker.gpu.yml logs -f worker-gpu"
