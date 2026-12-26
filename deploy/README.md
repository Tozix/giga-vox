# Деплой Giga-Vox

## Nginx (reverse proxy перед Master API)

- Базовый конфиг виртуального хоста: [nginx-gigavox.conf](nginx-gigavox.conf) (upstream `127.0.0.1:3000`).
- Пример для Docker-деплоя на порту `4545`: [nginx-vhost.conf.example](nginx-vhost.conf.example).
- В конфиге настроены:
  - `/ws/node` — чистый WebSocket с `Upgrade`/`Connection "upgrade"`, отключённой буферизацией и таймаутом `86400s` для Go CPU-воркеров.
  - `/api/v1/transcription/events` и `/api/v1/transcription/task/:id/events` — Server-Sent Events (SSE) с `proxy_buffering off`, `chunked_transfer_encoding on` и длинным `proxy_read_timeout`.
  - `/api/` — REST API и Swagger (`/api/docs`).

Установка:

```bash
sudo cp deploy/nginx-gigavox.conf /etc/nginx/sites-available/gigavox
sudo ln -s /etc/nginx/sites-available/gigavox /etc/nginx/sites-enabled/
# Подставьте свой server_name, upstream-порт и root, затем:
sudo nginx -t && sudo systemctl reload nginx
```

## Запуск Master Node (Docker)

```bash
cp .env.example .env
# Задайте POSTGRES_PASSWORD, JWT_SECRET, NODE_TOKEN, ADMIN_PASSWORD, API_PUBLIC_URL, CORS_ORIGINS
./deploy-master.sh
```

Для отладки БД можно отдельно поднять Adminer под debug-профилем:

```bash
docker compose --profile debug up -d adminer
```

## Сборка фронтенда (Node 24 + Vite 8)

Через Docker-артефакт (рекомендуется для сервера):

```bash
cp frontend/env.example frontend/.env
# Укажите VITE_API_URL=https://your-domain.com (или пусто для того же origin)
OUTPUT_DIR=/var/www/gigavox ./build-frontend.sh
```

Или локально на Node.js 24+:

```bash
cd frontend
npm ci
VITE_API_URL=https://your-domain.com npm run build
sudo mkdir -p /var/www/gigavox
sudo cp -r dist/* /var/www/gigavox/
```

## Запуск CPU-воркера (Docker)

```bash
cp worker/.env.example worker/.env
# Укажите MASTER_WS_URL=wss://your-domain.com/ws/node и NODE_TOKEN (как на Master)
./deploy-worker.sh
```
