# Сборка приложения
FROM node:22.20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
# Prisma 7 читает URL из prisma.config.ts (process.env.DATABASE_URL). При сборке задаём заглушку.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN npx prisma generate
RUN npm run build

# Продакшен-образ
FROM node:22.20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./
# Для prisma generate при сборке образа (реальный URL подставится при запуске из env_file).
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN npx prisma generate

# Миграции при старте (идемпотентно). Nest с outDir+src даёт dist/src/main.js.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/main.js"]
