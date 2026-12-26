# Giga-Vox Go CPU Worker

Нативный **CPU-only** вычислительный воркер на **Go 1.26** (`sherpa-onnx-go/v2`), выполняющий транскрибацию аудио моделью **GigaAM v4 ONNX INT8** с сегментацией **Silero VAD** и жёсткими ограничениями потребления CPU и памяти.

## Архитектура

- **ASR:** `GigaAM v4` ONNX INT8 (`v4_rnnt` NeMo Transducer по умолчанию, опционально `v4_ctc`; legacy-имена `v3_*`, `v2_*`, `rnnt`, `ctc` автоматически маппятся на `v4_rnnt` с предупреждением).
- **Предобработка и VAD:** декодирование через `ffmpeg` (`16 kHz mono PCM`) + сегментация Silero VAD ONNX (`MAX_SEGMENT_SEC=25`).
- **Транспорт с Master:** чистый WebSocket (`github.com/coder/websocket`) к `/ws/node` с JSON-конвертом `{ event, data }`, авторизацией `Authorization: Bearer <NODE_TOKEN>` и `X-Node-Id`, heartbeat и graceful shutdown.
- **3-уровневая опциональная диаризация (выключена по умолчанию):**
  1. Уровень сборки: без `-tags diarization` компилируется заглушка `internal/diarization/stub.go`; с `-tags diarization` — `internal/diarization/sherpa.go` (`pyannote-segmentation-3-0` + `3dspeaker`).
  2. Уровень рантайма воркера: `DIARIZATION_ENABLED=true`.
  3. Уровень Master: `DIARIZATION_FEATURE_ENABLED=true`.
  Подробнее: [`../docs/DIARIZATION.md`](../docs/DIARIZATION.md).
- **Voiceprints:** опциональное акустическое определение ролей `operator`/`client` по профилям `worker/voiceprints/<company_id>.json` (`VOICEPRINT_ENABLED=true`). Подробнее: [`../docs/VOICEPRINT.md`](../docs/VOICEPRINT.md).
- **SSRF-защита загрузчика аудио:** проверка резолвленного IP против DNS-rebinding, постоянная блокировка cloud metadata и link-local (`169.254.0.0/16`, `fe80::/10`, `0.0.0.0/8`, `::`, multicast), опциональный allowlist `AUDIO_URL_ALLOWED_HOSTS`, автоматическое разрешение хоста Master (`MASTER_WS_URL` / `API_PUBLIC_URL`), лимиты размера и таймауты.
- **Жёсткие лимиты CPU/RAM/RSS:** `GOMAXPROCS` (`WORKER_MAX_CPU_CORES`), ограничение потоков ONNX Runtime и `ffmpeg`, мягкий лимит Go GC `debug.SetMemoryLimit(75%)`, RSS admission control через `/proc/self/statm` (`MEMORY_ADMISSION_LIMIT_PCT`) — при превышении новые задачи отклоняются с причиной `memory_limit`.

## Бинарники (`cmd/`)

| Бинарник | Назначение |
| --- | --- |
| `cmd/worker` | Основной воркер: держит WebSocket-соединение с Master, принимает офферы и отправляет прогресс/результат. |
| `cmd/transcribe-cli` | Офлайн-утилита для локальной транскрибации и бенчмарка (выводит текст, сегменты, RTF, CPU-время и пиковый RSS). |
| `cmd/download-models` | Загрузчик моделей GigaAM v4 + Silero VAD (и опционально моделей диаризации `--diarization`, проверка SHA-256 `--verify-sha256`). |

## Локальная сборка и тестирование

Требуется **Go 1.26+**, **CGO** (C/C++ toolchain для `sherpa-onnx-go/v2`) и **`ffmpeg`**.

```bash
cd worker

# Статический анализ и unit-тесты с race detector
go vet ./...
go test -race ./...

# Загрузка моделей (базовые 237 МБ; добавьте --diarization для 282 МБ)
CGO_ENABLED=0 go build -o ./download-models ./cmd/download-models
./download-models --dir ./models
# ./download-models --dir ./models --diarization

# Сборка без диаризации (CPU-only по умолчанию)
CGO_ENABLED=1 go build -o ./worker ./cmd/worker
CGO_ENABLED=1 go build -o ./transcribe-cli ./cmd/transcribe-cli

# Сборка с опциональной CPU-диаризацией и voiceprints
CGO_ENABLED=1 go build -tags diarization -o ./worker ./cmd/worker
CGO_ENABLED=1 go build -tags diarization -o ./transcribe-cli ./cmd/transcribe-cli

# Офлайн-бенчмарк на локальном аудиофайле
./transcribe-cli --audio /path/to/audio.wav --models-dir ./models --json
# С диаризацией:
./transcribe-cli --audio /path/to/audio.wav --models-dir ./models --diarization --num-speakers 2 --json
```

Для быстрого локального запуска также доступен корневой скрипт `./run-worker.sh` (`ENABLE_DIARIZATION=true ./run-worker.sh`).

## Docker-сборка и запуск

Из корня репозитория (конфиг: [`../docker-compose.worker.yml`](../docker-compose.worker.yml)):

```bash
cp worker/.env.example worker/.env
# Укажите MASTER_WS_URL и NODE_TOKEN

# Рекомендуемый запуск через скрипт
./deploy-worker.sh

# Или напрямую через Docker Compose v5 (по умолчанию ENABLE_DIARIZATION=false, PRELOAD_MODELS=true)
docker compose --env-file ./worker/.env -f docker-compose.worker.yml up -d --build

# Сборка с опциональной CPU-диаризацией
ENABLE_DIARIZATION=true docker compose --env-file ./worker/.env -f docker-compose.worker.yml up -d --build
```

Cgroup-лимиты контейнера задаются переменными `WORKER_DOCKER_CPUS` (по умолчанию `2.0`) и `WORKER_DOCKER_MEM_LIMIT` (по умолчанию `2048m`). При `PRELOAD_MODELS=true` модели запекаются в образ при сборке.

## Переменные окружения (`worker/.env.example`)

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `MASTER_WS_URL` | `ws://master:3000/ws/node` | WebSocket-адрес Master (`/ws/node` добавляется автоматически, если не указан) |
| `API_PUBLIC_URL` | *(пусто)* | Публичный URL Master, хост которого автоматически добавляется в SSRF allowlist |
| `NODE_TOKEN` | *(обязательно)* | Общий секрет с Master (`>= 24` символов в `production`) |
| `NODE_ID` | `worker-cpu-1` | Уникальный идентификатор воркера в кластере |
| `ENVIRONMENT` / `LOG_LEVEL` | `production` / `INFO` | Режим работы и уровень структурированных логов (`log/slog`) |
| `HEARTBEAT_INTERVAL_SEC` | `15` | Интервал отправки heartbeat и телеметрии |
| `MODEL_TYPE` / `MODELS_DIR` | `v4_rnnt` / `/app/models` | Модель ASR (`v4_rnnt`, `v4_ctc`) и каталог моделей |
| `GIGAAM_V4_MODEL_URL` | *(пусто)* | Кастомный URL архива модели для `download-models` |
| `MAX_SEGMENT_SEC` | `25` | Максимальная длительность VAD-сегмента (сек); также `VAD_THRESHOLD`, `VAD_MIN_SILENCE_SEC`, `VAD_MIN_SPEECH_SEC` |
| `DIARIZATION_ENABLED` | `false` | Включить диаризацию в рантайме (требует сборку `-tags diarization` и модели) |
| `VOICEPRINT_ENABLED` | `false` | Включить voiceprint matching (`VOICEPRINT_DIR`, `VOICEPRINT_THRESHOLD=0.55`) |
| `WORKER_MAX_CPU_CORES` | `2` | Ограничение CPU-ядер (`GOMAXPROCS`) |
| `MAX_CONCURRENT_JOBS` | `1` | Максимум одновременных задач на воркере |
| `ONNX_NUM_THREADS` | `0` | Потоки ONNX Runtime (`0` = `max(1, floor(WORKER_MAX_CPU_CORES / MAX_CONCURRENT_JOBS))`) |
| `FFMPEG_THREADS` | `1` | Потоки `ffmpeg` |
| `WORKER_MAX_MEMORY_MB` | `1536` | Потолок RAM для Go GC (75%) и RSS admission control |
| `MEMORY_ADMISSION_LIMIT_PCT` | `85` | Порог RSS (%), выше которого новые офферы отклоняются (`memory_limit`) |
| `MAX_AUDIO_DOWNLOAD_MB` | `200` | Максимальный размер скачиваемого аудиофайла |
| `MAX_AUDIO_DURATION_SEC` | `7200` | Максимальная длительность аудио (2 часа) |
| `AUDIO_DOWNLOAD_TIMEOUT_SEC` | `120` | Таймаут скачивания аудио |
| `TASK_TIMEOUT_SEC` / `SHUTDOWN_TIMEOUT_SEC` | `1800` / `30` | Таймаут обработки задачи и graceful shutdown |
| `AUDIO_URL_ALLOW_PRIVATE` | `false` | Разрешить RFC1918/loopback для URL аудио (хост Master разрешён всегда; metadata/link-local запрещены всегда) |
| `AUDIO_URL_ALLOWED_HOSTS` | *(пусто)* | CSV allowlist доменов (`host` или `*.domain.com`; пусто = любые публичные хосты) |

## Реальные замеры производительности (CPU, 2 vCPU)

| Конфигурация | RTF | 1 мин аудио | Пиковый RSS (в покое) | Размер моделей |
| --- | --- | --- | --- | --- |
| `GigaAM v4 RNN-T INT8` (без диаризации) | **`0.04–0.10`** (~10–25× быстрее реального времени) | ~2.5–6 сек | **~440–505 МБ** (~340 МБ) | **237 МБ** |
| `GigaAM v4 RNN-T INT8` + диаризация | ~**`0.27`** | ~16 сек | ~**808 МБ** | **282 МБ** |

**Рекомендация для 2 vCPU:**
- `MAX_CONCURRENT_JOBS=1` (`ONNX_NUM_THREADS=2`) — минимальная задержка отдельной задачи.
- `MAX_CONCURRENT_JOBS=2` (`ONNX_NUM_THREADS=1`) — короткие файлы обрабатываются параллельно и не ждут длинных записей в очереди.
