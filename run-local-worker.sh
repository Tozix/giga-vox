#!/bin/bash

echo "========================================="
echo " Starting Giga-Vox Local Worker Node "
echo "========================================="

# Проверяем, установлен ли Python
if ! command -v python3 &> /dev/null; then
    echo "❌ Python3 не найден. Установите Python 3.10+"
    exit 1
fi

# Проверяем, установлен ли pip
if ! command -v pip &> /dev/null; then
    echo "❌ pip не найден. Установите pip"
    exit 1
fi

echo "📦 Installing worker dependencies..."
cd worker || exit
pip install -r requirements.txt

echo ""
echo "🔧 Configuring worker environment..."
export MASTER_WS_URL="ws://localhost:3000"
export NODE_TOKEN="secret_node_token"
export NODE_ID="local-worker-$(date +%s)"
export LOG_LEVEL="INFO"

echo "🎯 Worker ID: $NODE_ID"
echo "📡 Master URL: $MASTER_WS_URL"
echo "🔒 Node Token: ${NODE_TOKEN:0:6}..."

echo ""
echo "🚀 Starting worker node..."
python3 main.py

echo ""
echo "======================================"
echo "✅ Local worker stopped!"
echo "======================================"