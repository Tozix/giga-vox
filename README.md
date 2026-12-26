# Giga-Vox

Giga-Vox — распределённая **CPU-only** система транскрибации аудио на базе **GigaAM v4** (ONNX INT8 через `sherpa-onnx-go/v2`) с сегментацией Silero VAD, трёхуровневой опциональной диаризацией спикеров и акустическим сопоставлением voiceprint-профилей операторов.

## Архитектура системы

Проект состоит из трёх независимых компонентов:

1. **Master Node (`backend/`) — NestJS 12 + Node.js 24 + PostgreSQL 17 + Prisma 7.10.1**
   - REST API + OpenAPI 3.0 (`/api/docs`, машиночитаемые `/api/docs-json` и `/api/docs-yaml`) + публичная сводка лимитов и возможностей кластера `GET /api/v1/info`, обратная совместимость по маршрутам и legacy-алиасам моделей (`v3_*`, `v2_*` → `v4_rnnt`).
   - Чистый WebSocket `/ws/node` (`@nestjs/platform-ws` / `ws`, JSON-конверт `{ event, data }`, нативный `ping`/`pong`, авторизация через `Authorization: Bearer <NODE_TOKEN>` и `X-Node-Id`).
   - Стриминг прогресса и событий кластера по Server-Sent Events (`/api/v1/transcription/events` и `/api/v1/transcription/task/:taskId/events`) без передачи токенов в query-параметрах.
   - Capability-aware планировщик задач (`TaskScheduler`), аудит-события `TaskEvent`, повторный запуск (`POST /api/v1/transcription/task/:taskId/retry`), автоматическая очистка временных загрузок.

2. **Frontend (`frontend/`) — React 19.3 + Vite 8.4 + TailwindCSS 4.3**
   - Веб-студия транскрибации с drag-and-drop загрузкой и отправкой по URL, выбором модели/пунктуации и отображением возможностей кластера (`GET /api/v1/workers/capabilities`).
   - Live-прогресс через fetch-SSE с fallback на поллинг, интерактивный аудиоплеер с переходом по таймкодам сегментов, просмотр текста / сегментов / диалога, поиск и экспорт (`.txt`, `.srt`, `.vtt`, `.json`).
   - История и активные задачи с таймлайном `TaskEvent`, мониторинг воркеров (CPU/RAM/capabilities), управление API-токенами, графики статистики и встроенная API-документация.

3. **Worker Nodes (`worker/`) — Go 1.26 CPU-only (`sherpa-onnx-go/v2`)**
   - Компактный нативный Go-воркер без GPU-зависимостей: `GigaAM v4` ONNX INT8 (`v4_rnnt` по умолчанию, опционально `v4_ctc`) + Silero VAD ONNX + `ffmpeg`.
   - Жёсткие env-управляемые лимиты ресурсов (`WORKER_MAX_CPU_CORES`, `MAX_CONCURRENT_JOBS`, `ONNX_NUM_THREADS`, `FFMPEG_THREADS`, `WORKER_MAX_MEMORY_MB`, `debug.SetMemoryLimit(75%)`, `/proc/self/statm` RSS admission control) + cgroups в Docker Compose.
   - Трёхуровневая опциональная диаризация (по умолчанию выключена на этапе сборки, рантайма и Master) + акустический voiceprint matching (`worker/voiceprints/`).
   - SSRF-защищённый загрузчик аудио (проверка IP после DNS-резолва против DNS-rebinding, запрет cloud metadata/link-local, allowlist хостов, лимит размера и таймауты).

## Очередь задач и производительность (CPU-only)

### Как работает очередь

- Все входящие запросы на транскрибацию (`POST /api/v1/transcription/submit`, `/transcribe/file`, `/transcribe/url`) сохраняются в PostgreSQL со статусом `PENDING`.
- Пока подключённые воркеры заняты (`activeJobs >= MAX_CONCURRENT_JOBS`), остальные задачи ждут в FIFO-очереди и автоматически разбираются планировщиком `TaskScheduler` по мере освобождения слотов.
- При сбое воркера или истечении lease-таймаута задача возвращается в `PENDING` и повторно назначается до `maxAttempts = 3`.
- **Исключение:** запросы с `diarizationEnabled: true` при отключённой на Master (`DIARIZATION_FEATURE_ENABLED=false`) или недоступной на воркерах диаризации не ставятся в очередь, а сразу возвращают `400` / `503`.

### Замеры на CPU (2 vCPU, `GigaAM v4 RNN-T INT8`)

| Режим | RTF (меньше — быстрее) | 1 мин аудио | Пиковый RSS (idle) | Размер моделей |
| --- | --- | --- | --- | --- |
| **Базовый CPU ASR** (без диаризации) | **`0.04–0.10`** (~10–25× реального времени) | ~2.5–6 сек | **~440–505 МБ** (~340 МБ в покое) | **237 МБ** |
| **С опциональной диаризацией** (`-tags diarization`) | ~**`0.27`** | ~16 сек | ~**808 МБ** | **282 МБ** |

### Подбор `MAX_CONCURRENT_JOBS` для 2 vCPU

- `MAX_CONCURRENT_JOBS=1` (`ONNX_NUM_THREADS=2`) — минимальная задержка обработки каждой отдельной задачи.
- `MAX_CONCURRENT_JOBS=2` (`ONNX_NUM_THREADS=1`) — короткие аудиофайлы не ждут в очереди, пока обрабатывается длинная запись.

## Требования

- **Docker** и **Docker Compose** (v2+)
- Для локальной разработки без Docker:
  - **Node.js 24+** (для `backend/` и `frontend/`)
  - **Go 1.26+** и **CGO** + **`ffmpeg`** (для `worker/`)
  - **PostgreSQL 17** (или 15+)

## Быстрый старт

### 1. Локальная разработка (Master + Frontend + опционально Go Worker)

Подготовьте `.env` в `backend/` и `frontend/` (шаблоны: `backend/.env.example`, `frontend/env.example`) и запустите локальную PostgreSQL.

```bash
# Только Master + Frontend
./local-run.sh

# Весь стек, включая локальный Go CPU-воркер
cp worker/.env.example worker/.env
./local-run.sh --worker
```

Доступные адреса в dev-режиме:
- Master API: `http://localhost:3000`
- Worker WebSocket: `ws://localhost:3000/ws/node`
- Swagger UI: `http://localhost:3000/api/docs`
- Frontend: `http://localhost:5173`

### 2. Локальный запуск Go CPU-воркера

```bash
cp worker/.env.example worker/.env   # укажите MASTER_WS_URL, NODE_TOKEN, ENVIRONMENT=development
./run-worker.sh
```

Скрипт проверит наличие `go` и `ffmpeg`, при первом запуске скачает модели GigaAM v4 + Silero VAD через `download-models`, соберёт Go-бинарник и запустит воркер. Для сборки с диаризацией:

```bash
ENABLE_DIARIZATION=true ./run-worker.sh
```

**Офлайн-тест транскрибации без Master (`transcribe-cli`):**

```bash
cd worker
CGO_ENABLED=1 go build -o ./transcribe-cli ./cmd/transcribe-cli
./transcribe-cli --audio /path/to/audio.wav --models-dir ./models --json
```

Утилита выводит текст, сегменты, RTF, CPU-время и пиковое потребление RSS.

### 3. Production-деплой Master Node (Docker)

```bash
cp .env.example .env
# Обязательно задайте надёжные POSTGRES_PASSWORD, JWT_SECRET (>=24), NODE_TOKEN (>=24), ADMIN_PASSWORD (>=12)
./deploy-master.sh
```

`docker-compose.yml` поднимает `master` (NestJS 12 на `node:24-alpine`, non-root) и `postgres` (`postgres:17-alpine` с `pg_isready` healthcheck). Adminer вынесен в debug-профиль:

```bash
docker compose --profile debug up -d adminer
```

### 4. Production-деплой CPU Worker Node (Docker)

Воркер можно запускать на отдельном CPU-сервере — общая Docker-сеть с Master не требуется:

```bash
cp worker/.env.example worker/.env
# Укажите MASTER_WS_URL=wss://your-domain.com/ws/node и NODE_TOKEN (как на Master)
./deploy-worker.sh
```

При ручном запуске через Docker Compose v5 передавайте `--env-file ./worker/.env`, чтобы подставлялись `MASTER_WS_URL`, `NODE_ID` и `NODE_TOKEN`:

```bash
docker compose --env-file ./worker/.env -f docker-compose.worker.yml up -d --build
```

Если Master и Worker работают на одном VPS без hairpin NAT, добавьте в сервис `worker` в `docker-compose.worker.yml` маппинг `extra_hosts: ["your-domain.com:host-gateway"]` (подробнее в [`deploy/README.md`](deploy/README.md)).

Для включения опциональной CPU-диаризации:
1. Соберите образ с флагом `ENABLE_DIARIZATION=true`:
   ```bash
   ENABLE_DIARIZATION=true docker compose --env-file ./worker/.env -f docker-compose.worker.yml up -d --build
   ```
2. Включите `DIARIZATION_ENABLED=true` в `worker/.env` и `DIARIZATION_FEATURE_ENABLED=true` в `.env` на Master.

Лимиты контейнера управляются через `WORKER_DOCKER_CPUS` (по умолчанию `2.0`) и `WORKER_DOCKER_MEM_LIMIT` (по умолчанию `2048m`) в `.env` или окружении.

### 5. Сборка статики Frontend + Nginx

```bash
cp frontend/env.example frontend/.env
OUTPUT_DIR=/var/www/gigavox ./build-frontend.sh
```

Примеры конфигурации Nginx с проксированием `/ws/node` (raw WebSocket) и SSE без буферизации находятся в [`deploy/`](deploy/README.md).

## Ключевые переменные окружения

| Контур | Шаблон | Основные переменные |
| --- | --- | --- |
| **Root / Master** | [`.env.example`](.env.example), [`backend/.env.example`](backend/.env.example) | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `JWT_SECRET`, `NODE_TOKEN`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `DIARIZATION_FEATURE_ENABLED`, `API_PUBLIC_URL`, `CORS_ORIGINS` |
| **Worker (Go CPU)** | [`worker/.env.example`](worker/.env.example) | `MASTER_WS_URL`, `NODE_TOKEN`, `NODE_ID`, `MODEL_TYPE`, `DIARIZATION_ENABLED`, `WORKER_MAX_CPU_CORES`, `MAX_CONCURRENT_JOBS`, `ONNX_NUM_THREADS`, `FFMPEG_THREADS`, `WORKER_MAX_MEMORY_MB`, `MEMORY_ADMISSION_LIMIT_PCT`, `AUDIO_URL_ALLOW_PRIVATE`, `AUDIO_URL_ALLOWED_HOSTS`, `VOICEPRINT_ENABLED`, `VOICEPRINT_DIR` |
| **Frontend** | [`frontend/env.example`](frontend/env.example) | `VITE_API_URL`, `VITE_APP_TITLE` |

## Документация

- [`backend/README.md`](backend/README.md) — Master Node (NestJS 12, Prisma 7, REST/WS/SSE API)
- [`frontend/README.md`](frontend/README.md) — Веб-студия (React 19.3, Vite 8.4, TailwindCSS 4.3)
- [`worker/README.md`](worker/README.md) — Go 1.26 CPU-воркер (GigaAM v4 INT8, VAD, диаризация, лимиты)
- [`docs/README.md`](docs/README.md) — общий индекс документации
- [`docs/DIARIZATION.md`](docs/DIARIZATION.md) — 3-уровневая опциональная диаризация, FID-датасет и правила качества
- [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md) — акустические voiceprint-профили операторов в Go-воркере
- [`docs/PROD_UPGRADE.md`](docs/PROD_UPGRADE.md) — чек-лист обновления и миграции продакшена
- [`docs/RECOMMENDATIONS.md`](docs/RECOMMENDATIONS.md) — статус аудита безопасности и roadmap
- [`deploy/README.md`](deploy/README.md) — настройка Nginx (`/ws/node`, SSE), SSL и деплой
- [`frontend/DESIGN.md`](frontend/DESIGN.md) — дизайн-система веб-студии
- [`AGENTS.md`](AGENTS.md) — справочник по командам, архитектуре и конвенциям проекта
