# Чек-лист обновления продакшена (v2 — Go CPU Worker, NestJS 12, Raw WS)

Руководство по переводу продакшен-инсталляции Giga-Vox на полностью **CPU-only** стек:
- **Worker**: Go 1.26 (`sherpa-onnx-go/v2`, GigaAM v4 ONNX INT8, Silero VAD, жёсткие лимиты CPU/RAM/RSS + Docker cgroups)
- **Backend (Master)**: NestJS 12 + Node.js 24 Alpine + Prisma 7.10.1 + PostgreSQL 17 + чистый WebSocket `/ws/node` + SSE + fail-fast проверка секретов
- **Frontend**: React 19.3 + Vite 8.4 + TailwindCSS 4.3 (Node.js 24 Alpine build)

> **Breaking changes протокола воркеров:** воркеры теперь подключаются по чистому WebSocket `/ws/node` с заголовками `Authorization: Bearer <NODE_TOKEN>` и `X-Node-Id` (без query-параметров). Обновите Nginx, Master и воркеры согласованно. Публичный REST API для внешних клиентов обратно совместим (включая legacy-алиасы моделей `v3_*`/`v2_*`).

---

## 1. Подготовка секретов и корневого `.env` (Master)

В новом `docker-compose.yml` полностью убраны захардкоженные пароли PostgreSQL, а Master в `NODE_ENV=production` выполняет **fail-fast валидацию** секретов при старте:

| Переменная | Требование в production | Назначение |
| --- | --- | --- |
| `POSTGRES_USER` | по умолчанию `gigavox` | пользователь PostgreSQL |
| `POSTGRES_PASSWORD` | **обязательна** (без дефолта) | пароль PostgreSQL |
| `POSTGRES_DB` | по умолчанию `gigavox` | имя базы данных |
| `JWT_SECRET` | **>= 24 символа**, не placeholder | подпись JWT |
| `NODE_TOKEN` | **>= 24 символа**, не placeholder, совпадает с воркерами | авторизация `/ws/node` и `/api/internal/files/:taskId` |
| `ADMIN_USERNAME` | по умолчанию `admin` | логин администратора |
| `ADMIN_PASSWORD` | **>= 12 символов**, не placeholder | пароль администратора |
| `DIARIZATION_FEATURE_ENABLED` | `false` (по умолчанию) или `true` | глобальный feature-flag диаризации |
| `API_PUBLIC_URL` | публичный HTTPS/HTTP URL | формирование ссылок и auto-allow хоста Master в воркере |
| `CORS_ORIGINS` | список origin'ов через запятую | разрешённые домены фронтенда |

```bash
cp .env.example .env
# Заполните реальные секреты в .env (права 600)
chmod 600 .env
```

> **Примечание при обновлении существующей БД PostgreSQL:** если ранее контейнер использовал `postgres:15-alpine` с томом `postgres_data`, сделайте логический дамп (`pg_dump`) до перехода на `postgres:17-alpine` и восстановите данные в чистый том (мажорные версии PostgreSQL несовместимы по бинарному формату PGDATA).

---

## 2. Миграция БД (Prisma 7.10.1)

Контейнер `master` автоматически запускает `npx prisma migrate deploy` перед стартом приложения. Миграция `20261226_cascade_and_capabilities` выполняет два безопасных изменения:
1. Добавляет `ON DELETE CASCADE` на внешний ключ `task_events.task_id`.
2. Добавляет nullable JSONB-колонку `worker_nodes.capabilities`.

Существующие строки не затрагиваются.

---

## 3. Обновление конфигурации Nginx

Замените старый прокси-блок на новый WebSocket `/ws/node` и добавьте небуферизируемый прокси для SSE-стримов. Эталонные конфиги:
- [`deploy/nginx-gigavox.conf`](../deploy/nginx-gigavox.conf)
- [`deploy/nginx-vhost.conf.example`](../deploy/nginx-vhost.conf.example)

Ключевые директивы:
- `location /ws/node` — `proxy_http_version 1.1`, `Upgrade $http_upgrade`, `Connection "upgrade"`, `proxy_buffering off`, `proxy_read_timeout 86400s`.
- `location ~ ^/api/v1/transcription/(events|task/[^/]+/events)$` — `proxy_buffering off`, `proxy_cache off`, `chunked_transfer_encoding on`, `proxy_read_timeout 86400s`.
- `client_max_body_size 256M;` — согласовано с лимитом загрузки 200 МБ.

Проверьте и примените конфиг:
```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## 4. Деплой Master и Frontend

```bash
# 1. Поднять Master + PostgreSQL 17
./deploy-master.sh

# 2. Проверить healthcheck (должен вернуть db: "up" и status)
curl -fsS http://127.0.0.1:${MASTER_HOST_PORT:-4545}/api/health

# 3. Пересобрать и выложить статику фронтенда (Node 24 + Vite 8)
cp frontend/env.example frontend/.env
# Отредактируйте frontend/.env (VITE_API_URL)
OUTPUT_DIR=/var/www/gigavox ./build-frontend.sh
```

Adminer больше не запускается по умолчанию (вынесен в debug-профиль):
```bash
docker compose --profile debug up -d adminer
```

---

## 5. Настройка и деплой Go CPU-воркеров

Подготовьте `worker/.env` по шаблону [`worker/.env.example`](../worker/.env.example):

```bash
cp worker/.env.example worker/.env
```

Обязательно проверьте ключевые параметры:
- `MASTER_WS_URL=wss://your-domain.com/ws/node` (или `ws://<master-ip>:4545/ws/node` во внутренней сети)
- `NODE_TOKEN=<тот же токен >= 24 символов, что в Master .env>`
- `NODE_ID=<уникальный ID воркера: [a-zA-Z0-9._-]{1,128}>`
- `MODEL_TYPE=v4_rnnt`
- `DIARIZATION_ENABLED=false` (или `true`, если образ собран с `ENABLE_DIARIZATION=true`)
- `WORKER_MAX_CPU_CORES=2`, `MAX_CONCURRENT_JOBS=1`, `ONNX_NUM_THREADS=0` (авто), `FFMPEG_THREADS=1`
- `WORKER_MAX_MEMORY_MB=1536`, `MEMORY_ADMISSION_LIMIT_PCT=85`
- `AUDIO_URL_ALLOW_PRIVATE=false` (хост Master разрешается автоматически; при загрузке с приватных интранет-серверов укажите `AUDIO_URL_ALLOW_PRIVATE=true` и ограничьте `AUDIO_URL_ALLOWED_HOSTS`)

Cgroup-лимиты контейнера задаются в корневом `.env` (или переменных окружения перед запуском):
```env
WORKER_DOCKER_CPUS=2.0
WORKER_DOCKER_MEM_LIMIT=2048m
ENABLE_DIARIZATION=false
PRELOAD_MODELS=true
```

Запуск воркера:
```bash
./deploy-worker.sh
```

Для сборки воркера с опциональной CPU-диаризацией:
```bash
ENABLE_DIARIZATION=true ./deploy-worker.sh
```

---

## 6. Проверки после деплоя

1. **Master health и capabilities:**
   ```bash
   curl -fsS https://your-domain.com/api/health
   ```
   Проверьте: `"db": "up"`, `"onlineWorkers": >= 1`, ожидаемое значение `"diarizationAvailable"`.
2. **Логи воркера:**
   ```bash
   docker compose -f docker-compose.worker.yml logs -f worker
   ```
   Воркер при старте выводит сводку лимитов (`cpu_cores`, `onnx_threads`, `mem_limit_mb`, `diarization`, `master_ws_url`) без секретов и подключается к `/ws/node` с получением `worker_ack`.
3. **Офлайн-проверка ASR внутри контейнера воркера:**
   ```bash
   docker compose -f docker-compose.worker.yml exec worker transcribe-cli --help
   ```
4. **Проверка SSE и UI:** откройте веб-интерфейс, загрузите короткий аудиофайл (10–30 с), убедитесь, что прогресс обновляется в реальном времени (SSE без буферизации), аудиоплеер перематывается по сегментам и задача завершается со статусом `COMPLETED`.

---

## 7. Откат (Rollback)

1. Остановите новые контейнеры (`docker compose down` / `docker compose -f docker-compose.worker.yml down`).
2. Восстановите резервную копию БД (`pg_restore` / `psql`) и предыдущие `.env` / Nginx конфиг.
3. Переключите репозиторий на предыдущий релизный тег/коммит и поднимите сервисы заново.
