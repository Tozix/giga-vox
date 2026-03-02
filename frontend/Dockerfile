# Сборка фронтенда (production). Результат в /app/dist.
# Переменные Vite берутся из frontend/.env (скопируй frontend/env.example в .env и отредактируй).
FROM node:22.20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Контейнер нужен только для docker cp; не запускаем приложение
CMD ["true"]
