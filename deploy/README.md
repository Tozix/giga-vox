# Деплой Giga-Vox

## Nginx (хост перед контейнером с API)

- Конфиг виртуального хоста: [nginx-gigavox.conf](nginx-gigavox.conf)
- Бэкенд (master) должен быть доступен на `127.0.0.1:3000` (например, `docker-compose up -d` с пробросом порта 3000).

Установка:

```bash
sudo cp deploy/nginx-gigavox.conf /etc/nginx/sites-available/gigavox
sudo ln -s /etc/nginx/sites-available/gigavox /etc/nginx/sites-enabled/
# Подставьте свой server_name и root в конфиге, затем:
sudo nginx -t && sudo systemctl reload nginx
```

Сборка фронта под этот хост (в корне репозитория):

```bash
cd frontend
npm run build
sudo mkdir -p /var/www/gigavox
sudo cp -r dist/* /var/www/gigavox/
```

Убедитесь, что фронт ходит в API по тому же хосту (относительный URL или `VITE_API_URL` при сборке), например:

```bash
VITE_API_URL=https://your-domain.com npm run build
```
