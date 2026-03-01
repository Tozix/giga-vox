#!/bin/bash

# Останавливаем все запущенные фоновые процессы при выходе (Ctrl+C)
trap "kill 0" EXIT

echo "========================================="
echo " Starting Giga-Vox Local Dev Environment "
echo "========================================="

echo "-> Starting Master Node (NestJS)..."
cd backend-nestjs || exit
npm run dev &
cd ..

echo "-> Starting Frontend (Vite)..."
cd frontend || exit
npm run dev &
cd ..

echo ""
echo "======================================"
echo "✅ Development environment started!"
echo "🔗 Master API: http://localhost:3000"
echo "🔗 Frontend:   http://localhost:5173"
echo "🛑 Press Ctrl+C to stop all processes"
echo "======================================"
echo ""

wait
