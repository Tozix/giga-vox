# Сборка приложения
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
# Prisma 7 читает URL из prisma.config.ts (process.env.DATABASE_URL). При сборке задаём заглушку.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN npx prisma generate
RUN npm run build

# Продакшен-образ
FROM node:24-alpine AS runner

WORKDIR /app

RUN addgroup -S nestjs && adduser -S nestjs -G nestjs

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Копируем собранный код, Prisma-схему/миграции и сгенерированный Prisma Client без повторного prisma generate
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma

RUN mkdir -p /app/uploads && chown -R nestjs:nestjs /app

USER nestjs

ENV NODE_ENV=production
EXPOSE 3000

# Миграции при старте (идемпотентно). Nest с outDir+src даёт dist/src/main.js.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/main.js"]
