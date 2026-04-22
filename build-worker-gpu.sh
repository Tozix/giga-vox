#!/bin/bash

set -e

echo "==============================================="
echo " Building Giga-Vox GPU Worker Image (Docker) "
echo "==============================================="

docker-compose -f docker-compose.worker.gpu.yml build worker-gpu

echo ""
echo "GPU Worker image successfully built"
