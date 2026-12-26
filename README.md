# Giga-Vox

Giga-Vox — это распределенная система транскрибации аудио с использованием
моделей **GigaAM v4** (`v4_rnnt` по умолчанию, `v4_ctc`, `multilingual_v2_rnnt`;
сохранена обратная совместимость API с `v3_*`/`v2_*`). Проект включает панель
управления (фронтенд), управляющий сервер (мастер-нода) и независимые
вычислительные узлы (воркеры) с поддержкой диаризации и voiceprint-распознавания
операторов.

## Архитектура системы

Проект состоит из трех основных компонентов:

1. **Master Node (NestJS 11 + PostgreSQL + Prisma 7)** — серверное приложение,
   которое предоставляет REST API для фронтенда и принимает WebSocket-подключения
   воркеров по Socket.IO (`/ws/node`). Мастер-нода хранит задачи в БД,
   распределяет их между свободными воркерами и собирает статистику.

2. **Frontend (React 19 + Vite 7 + TailwindCSS 4)** — панель управления
   (Dashboard) для пользователей и администраторов. Позволяет:
   - Загружать файлы для расшифровки.
   - Просматривать историю задач и статистику.
   - Управлять API-токенами.
   - Отслеживать статусы подключенных воркеров (нагрузка, ресурсы, статус
     онлайн).

3. **Worker Nodes (Python 3.10+ + PyTorch >=2.6 + Socket.IO)** — вычислительные
   узлы, выполняющие распознавание речи на **GigaAM v4** (`v4_rnnt`, `v4_ctc`,
   `multilingual_v2_rnnt`), диаризацию спикеров (`senko`, `wespeaker`, `pyannote`)
   и опциональную акустическую идентификацию операторов (`voiceprints`). Они
   подключаются к мастер-ноде по `Socket.IO`, отчитываются о ресурсах (CPU, RAM)
   и забирают задачи в работу. Воркеры изолированы и могут разворачиваться на
   отдельных серверах с GPU или CPU.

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

| Переменная            | Описание                                             | По умолчанию            |
| --------------------- | ---------------------------------------------------- | ----------------------- |
| `MASTER_WS_URL`       | URL мастер-ноды для WebSocket подключения            | `http://localhost:3000` |
| `NODE_TOKEN`          | Секретный токен авторизации (совпадает с бэкендом)   | *(обязателен в prod)*   |
| `NODE_ID`             | Уникальный идентификатор воркера                     | auto-generated          |
| `MODEL_TYPE`          | Модель GigaAM (`v4_rnnt`, `v4_ctc`, `multilingual_v2_rnnt`) | `v4_rnnt`        |
| `LOG_LEVEL`           | Уровень логирования                                  | `INFO`                  |
| `VOICEPRINT_ENABLED`  | Акустическое определение роли operator/client        | `false`                 |

Полный список параметров и рекомендаций для телефонии см. в [`worker/.env.example`](worker/.env.example).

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

На сервере запускается только контейнер воркера; сеть Docker с мастером не нужна. Для CPU используется `docker-compose.worker.yml`, для GPU — `docker-compose.worker.gpu.yml`. Оба compose-файла монтируют `./worker/models:/app/models`, `./worker/models/hf:/root/.cache/huggingface` и `./worker/voiceprints:/app/voiceprints` для сохранения моделей и voiceprint-профилей операторов.

## Конфигурация

### Master Node (`backend/.env`, шаблон — [`backend/.env.example`](backend/.env.example))

- `DATABASE_URL` — ссылка на PostgreSQL
- `PORT` — порт API (по умолчанию `3000`)
- `API_PUBLIC_URL` — публичный URL API (для воркеров и клиентов)
- `JWT_SECRET` — секрет для JWT-токенов
- `NODE_TOKEN` — токен авторизации воркеров
- `ADMIN_USERNAME`, `ADMIN_PASSWORD` — данные локального администратора
- `CORS_ORIGINS` — разрешённые CORS-origin'ы для HTTP и WebSocket

### Frontend (`frontend/.env`)

- `VITE_API_URL` — URL бэкенд API (по умолчанию `http://localhost:3000`)
- `VITE_APP_TITLE` — название приложения

## Документация

- [`docs/README.md`](docs/README.md) — общий индекс документации
- [`docs/DIARIZATION.md`](docs/DIARIZATION.md) — настройка и регрессия качества диаризации
- [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md) — регистрация voiceprint-профилей операторов (`enroll_operator.py`)
- [`docs/PROD_UPGRADE.md`](docs/PROD_UPGRADE.md) — чек-лист обновления продакшена
- [`docs/RECOMMENDATIONS.md`](docs/RECOMMENDATIONS.md) — технические рекомендации и backlog

## API Документация

Swagger-документация генерируется автоматически: `http://localhost:3000/api/docs`
