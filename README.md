# Giga-Vox

Giga-Vox — это распределенная система транскрибации аудио с использованием
модели GigaAM. Проект включает в себя панель управления (фронтенд), управляющий
сервер (мастер-нода) и множество независимых вычислительных узлов (воркеров),
которые занимаются непосредственно распознаванием речи.

## Архитектура системы

Проект состоит из трех основных компонентов:

1. **Master Node (NestJS + PostgreSQL + Prisma)** Серверное приложение, которое
   предоставляет REST API для фронтенда и принимает WebSocket-подключения от
   воркеров. Мастер-нода хранит все задачи в базе данных, распределяет их между
   свободными воркерами и предоставляет статистику.

2. **Frontend (React + Vite + TailwindCSS)** Панель управления (Dashboard) для
   конечных пользователей и администраторов. Позволяет:
   - Загружать файлы для расшифровки.
   - Просматривать историю задач и статистику.
   - Управлять API токенами.
   - Отслеживать статусы подключенных воркеров (нагрузка, ресурсы, статус
     онлайн).

3. **Worker Nodes (Python + PyTorch + Socket.IO)** Вычислительные узлы, которые
   непосредственно выполняют "тяжелую" работу с использованием ML/AI-моделей
   (Whisper, GigaAM). Они подключаются к мастер-ноде по `Socket.IO`,
   отчитываются о своих ресурсах (CPU, RAM) и забирают задачи в работу. Воркеры
   полностью изолированы и могут быть развернуты на разных физических серверах с
   GPU или мощными CPU.

## Требования

- **Docker** и **Docker Compose**
- Для локальной разработки без Docker:
  - Node.js 18+ (для бэкенда и фронтенда)
  - Python 3.10+ (для воркеров)
  - PostgreSQL 15+

## Установка и запуск

### 1. Локальная разработка (Master + Frontend)

```bash
./local-run.sh
```

Скрипт параллельно запустит:

- NestJS API на `http://localhost:3000` (документация Swagger:
  `http://localhost:3000/api/docs`)
- React/Vite фронтенд на `http://localhost:5173`

_Убедитесь, что вы предварительно настроили `.env` файлы в папках `backend` и
`frontend`, а также выполнили `npm install` и подняли локальную БД._

### 2. Локальная разработка (Master + Frontend + Worker)

Чтобы запустить весь стек (включая воркер) одной командой:

```bash
./local-run.sh --worker
```

### 3. Локальный запуск Worker Node (venv)

Для тестирования воркера без Docker (из корня проекта):

```bash
cp worker/.env.example worker/.env   # отредактируйте переменные
./run-worker.sh
```

Скрипт автоматически:

- Создаст Python venv (`.venv`) при первом запуске
- Установит зависимости из `requirements.txt`
- Загрузит переменные из `.env`
- Запустит `main.py`

Необходимые переменные окружения (`worker/.env`):

| Переменная      | Описание                                           | По умолчанию            |
| --------------- | -------------------------------------------------- | ----------------------- |
| `MASTER_WS_URL` | URL мастер-ноды для WebSocket подключения          | `http://localhost:3000` |
| `NODE_TOKEN`    | Секретный токен авторизации (совпадает с бэкендом) | `change_me_node_secret` |
| `NODE_ID`       | Уникальный идентификатор воркера                   | auto-generated          |
| `LOG_LEVEL`     | Уровень логирования                                | `INFO`                  |

**Тест транскрибации без Master (диаризация и ASR):** из каталога `worker` в активированном venv:

```bash
python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2
python scripts/run_transcription_test.py /path/to/audio.mp3 --no-diarization
```

Скрипт выводит результат диаризации и предупреждение, если обнаружен один спикер вместо двух. **Похожие голоса / разное качество:** в `worker/.env` задайте `DIARIZATION_MER_COS=0.95` или `0.98` и/или `DIARIZATION_ACCURATE=true`. Если на одном файле 2 спикера, на другом 1 (при тех же настройках) — поднимите `DIARIZATION_MER_COS=0.98` (см. [senko FAQ](https://github.com/narcotic-sh/senko#known-limitations)).

### 4. Запуск Master Node через Docker (Production)

Перед первым запуском подготовьте конфигурацию:

```bash
cp backend/.env.example backend/.env
# Отредактируйте backend/.env: пароли БД, JWT_SECRET, NODE_TOKEN, ADMIN_*
```

Затем:

```bash
./deploy-master.sh
```

Поднимет контейнеры `master` и `db` через `docker-compose.yml` (переменные подхватываются из `backend/.env`).

### 5. Запуск Worker Node через Docker (отдельный сервер)

Воркер ставится на **отдельной машине** и подключается к Master по URL.

Перед первым запуском:

```bash
cp worker/.env.example worker/.env
# Обязательно: MASTER_WS_URL — URL твоего мастер-сервера (https://api.example.com или http://IP:3000)
# NODE_TOKEN — такой же, как в backend/.env на мастер-ноде
```

Запуск:

```bash
./deploy-worker.sh
```

На сервере только контейнер воркера; сеть Docker с мастером не нужна. Можно копировать `docker-compose.worker.yml`, `worker/` и `deploy-worker.sh` на любую машину и масштабировать воркеры.

## Конфигурация

### Master Node (`backend/.env`)

- `DATABASE_URL` — ссылка на PostgreSQL
- `PORT` — порт API (по умолчанию `3000`)
- `JWT_SECRET` — секрет для JWT-токенов
- `NODE_TOKEN` — токен авторизации воркеров
- `ADMIN_USERNAME`, `ADMIN_PASSWORD` — данные локального администратора

### Frontend (`frontend/.env`)

- `VITE_API_URL` — URL бэкенд API (по умолчанию `http://localhost:3000`)
- `VITE_APP_TITLE` — название приложения

## API Документация

Swagger-документация генерируется автоматически: `http://localhost:3000/api/docs`
