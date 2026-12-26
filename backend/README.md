# Giga-Vox Master Node (Backend)

Управляющий сервер Giga-Vox на **NestJS 12** и **Node.js 24 Alpine** с PostgreSQL 17, Prisma 7, чистым WebSocket `/ws/node` для Go CPU-воркеров и Bearer-авторизованным SSE для веб-клиентов.

## Стек и архитектура

- **Runtime & Framework:** Node.js 24+, NestJS 12, TypeScript 5.9 (strict mode)
- **База данных:** PostgreSQL 17 + Prisma 7.10.1 (`@prisma/adapter-pg` / `pg`)
- **Протокол воркеров:** чистый WebSocket `/ws/node` на `@nestjs/platform-ws` (`ws`), JSON-конверт `{ event, data }`, нативные `ping`/`pong`, аутентификация по заголовкам `Authorization: Bearer <NODE_TOKEN>` и `X-Node-Id`
- **Realtime для клиентов:** Server-Sent Events (SSE) с заголовком `Authorization: Bearer` (токены никогда не передаются в query string)
- **Планировщик (`TaskScheduler`):** FIFO-очередь в PostgreSQL (`PENDING`), capability-aware диспетчеризация по воркерам, автоматический возврат в очередь при сбое или истечении lease-таймаута (`maxAttempts = 3`), аудит-события `TaskEvent` и автоочистка временных загрузок
- **Безопасность:** `RolesGuard`, проверка `Token.isActive` в БД в `JwtStrategy`, сравнение секретов через `crypto.timingSafeEqual`, fail-fast валидация слабых секретов в `production` (`JWT_SECRET >= 24`, `NODE_TOKEN >= 24`, `ADMIN_PASSWORD >= 12`), `helmet`, `@nestjs/throttler`

## Модули (`src/modules/`)

- `auth/` — вход администратора (`JWT`), проверка профиля и отзыв/выход
- `tasks/` — приём аудио (файл/URL), очередь, SSE-стримы, повторный запуск (`retry`), история, статистика, мониторинг и внутренняя выдача файлов воркерам
- `workers/` — реестр воркеров, WebSocket-шлюз `/ws/node`, агрегированные capabilities и состояние очереди
- `tokens/` — CRUD API-токенов и статистика их использования

## Основные маршруты API

Полная интерактивная спецификация доступна в Swagger UI: `GET /api/docs`, машиночитаемые спецификации OpenAPI 3.0 — `GET /api/docs-json` и `GET /api/docs-yaml`, живая сводка лимитов и возможностей кластера — `GET /api/v1/info`.

| Группа | Маршруты | Назначение |
| --- | --- | --- |
| **Health & Info** | `GET /`, `GET /api/health`, `GET /api/v1/info` | Состояние сервиса/БД и публичная информация о лимитах, моделях и кластере |
| **OpenAPI** | `GET /api/docs`, `GET /api/docs-json`, `GET /api/docs-yaml` | Swagger UI и машиночитаемая спецификация OpenAPI 3.0 (JSON / YAML) |
| **Auth** | `POST /api/v1/auth/login`, `GET /api/v1/auth/profile`, `POST /api/v1/auth/logout` | JWT-авторизация администратора |
| **Transcription** | `POST /api/v1/transcription/submit`, `POST /api/v1/transcription/transcribe/file`, `POST /api/v1/transcription/transcribe/url` | Постановка задачи в очередь (файл или URL; legacy-алиасы `v3_*`/`v2_*` маппятся на `v4_rnnt`) |
| **Tasks** | `GET /api/v1/transcription/task/:taskId`, `POST /api/v1/transcription/task/:taskId/retry`, `GET /api/v1/transcription/task/:taskId/audio` | Статус, результат, повторный запуск и потоковое воспроизведение аудио |
| **History & Stats** | `GET /api/v1/transcription/history`, `GET /api/v1/transcription/stats`, `GET /api/v1/transcription/monitoring`, `GET /api/v1/transcription/all` | История, метрики и список задач |
| **SSE (Bearer)** | `GET /api/v1/transcription/events`, `GET /api/v1/transcription/task/:taskId/events` | События кластера и live-прогресс задачи |
| **Workers** | `GET /api/v1/workers`, `GET /api/v1/workers/capabilities`, `GET /api/v1/workers/queue-state`, `POST /api/v1/workers` | Подключённые воркеры, возможности кластера и состояние очереди |
| **Admin Tokens** | `GET/POST /api/v1/admin/tokens`, `GET/PUT/DELETE /api/v1/admin/tokens/:id`, `GET /api/v1/admin/tokens/:id/statistics` | Управление API-токенами и аналитика (только `ADMIN`) |
| **Internal** | `GET /api/internal/files/:taskId` | Загрузка временного аудиофайла воркером (по `NODE_TOKEN`) |
| **Worker WS** | `ws(s)://<host>/ws/node` | Двусторонний канал связи с Go CPU-воркерами |

## Переменные окружения

Шаблон: [`backend/.env.example`](.env.example). Основные переменные:

- `PORT` (по умолчанию `3000`), `NODE_ENV`, `DATABASE_URL`
- `API_PUBLIC_URL`, `CORS_ORIGINS`, `UPLOAD_DIR`
- `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_TOKEN`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`
- `DIARIZATION_FEATURE_ENABLED` (`false` по умолчанию)
- Опциональные лимиты: `RATE_LIMIT_TTL_SEC` (`60`), `RATE_LIMIT_MAX_REQUESTS` (`120`), `MAX_AUDIO_UPLOAD_MB` (`200`), `MAX_AUDIO_DURATION_SEC` (`7200`)

## Команды разработки

Требуется **Node.js 24+** и **PostgreSQL 17** (или 15+).

```bash
cd backend
cp .env.example .env
npm ci

# Prisma 7
npx prisma validate
npx prisma generate
npx prisma migrate dev          # разработка
npx prisma migrate deploy       # продакшен
npx prisma studio               # GUI для БД

# Запуск и сборка
npm run dev                     # watch-режим (порт 3000)
npm run build                   # production build (dist/)
npm run start:prod              # запуск собранного dist/main

# Проверки качества
npx eslint "{src,test}/**/*.ts" --max-warnings 0
npm run format
npm test                        # unit-тесты (Jest)
npm run test:cov                # покрытие
npm run test:e2e                # e2e-тесты
```

## Production-деплой

Используйте корневой `docker-compose.yml` и скрипт `./deploy-master.sh` — подробнее в [`../README.md`](../README.md) и [`../deploy/README.md`](../deploy/README.md).
