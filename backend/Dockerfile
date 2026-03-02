# Сборка приложения
FROM node:22.20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npx prisma generate
RUN npm run build

# Продакшен-образ
FROM node:22.20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
RUN npx prisma generate

# Миграции при старте (идемпотентно). Можно убрать и запускать вручную.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
