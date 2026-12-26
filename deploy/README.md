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

### SSL-сертификат через Certbot

```bash
sudo apt-get update && sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
# Проверка автообновления:
sudo certbot renew --dry-run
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

При ручном запуске через Docker Compose v5 обязательно передавайте `--env-file ./worker/.env`, чтобы интерполяция переменных (`MASTER_WS_URL`, `NODE_ID`, `NODE_TOKEN`) брала значения из `worker/.env`:

```bash
docker compose --env-file ./worker/.env -f docker-compose.worker.yml up -d --build
```

### Single-host VPS без hairpin NAT

Если Master (за Nginx с TLS) и Docker-воркер работают на одном сервере, провайдер может не поддерживать hairpin NAT (запрос из контейнера на собственный внешний IP по `your-domain.com` зависает по таймауту). В этом случае:

1. Добавьте `extra_hosts` в сервис `worker` в `docker-compose.worker.yml`:
   ```yaml
   services:
     worker:
       extra_hosts:
         - "your-domain.com:host-gateway"
   ```
2. При необходимости (для локальных утилит/проверок на хосте) добавьте в `/etc/hosts` на самом VPS:
   ```text
   127.0.0.1 your-domain.com
   ```
   Убедитесь, что Nginx слушает на `0.0.0.0:443` (или на интерфейсе Docker bridge), чтобы контейнер мог подключиться к `host-gateway:443` с валидным SNI/TLS-сертификатом.
