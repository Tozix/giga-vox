# Опциональная диаризация спикеров (CPU-only Go Worker)

В Giga-Vox диаризация спикеров реализована по **3-уровневой opt-in модели** и по умолчанию **выключена** на всех уровнях, чтобы базовый CPU-воркер потреблял минимум RAM и CPU для быстрого распознавания речи на **GigaAM v4 ONNX INT8**.

## 3 уровня управления диаризацией

### Уровень 1 — Этап сборки (`worker/Dockerfile` и Go build tags)

- **По умолчанию (`ENABLE_DIARIZATION=false`, тег `!diarization`):**
  - Компилируется заглушка `worker/internal/diarization/stub.go`.
  - Модели диаризации не скачиваются и не включаются в Docker-образ.
  - Воркер честно сообщает в `capabilities`: `diarization: false`, `diarization_build: false`, `diarization_reason: "disabled_at_build"`.
- **Сборка с диаризацией (`ENABLE_DIARIZATION=true`, `-tags diarization`):**
  - Компилируется реализация `worker/internal/diarization/sherpa.go` (на базе `sherpa-onnx-go/v2`: `pyannote-segmentation-3-0` ONNX + `3dspeaker` speaker embedding extractor на CPU) вместе с `worker/internal/diarization/voiceprints.go`.
  - При `PRELOAD_MODELS=true` утилита `download-models --diarization` загружает модели сегментации и спикер-эмбеддингов в `/app/models`.

```bash
# Сборка Docker-образа воркера с поддержкой диаризации
ENABLE_DIARIZATION=true docker compose -f docker-compose.worker.yml up -d --build

# Локальная сборка Go-бинарников с диаризацией
cd worker
CGO_ENABLED=0 go build -o ./download-models ./cmd/download-models
./download-models --dir ./models --diarization
CGO_ENABLED=1 go build -tags diarization -o ./worker ./cmd/worker
CGO_ENABLED=1 go build -tags diarization -o ./transcribe-cli ./cmd/transcribe-cli
```

### Уровень 2 — Этап запуска воркера (`worker/.env`)

Даже если бинарник собран с `-tags diarization`, в рантайме диаризация управляется флагом:

```env
DIARIZATION_ENABLED=false   # true — загрузить модели диаризации в RAM
```

- При `DIARIZATION_ENABLED=false` модели диаризации не загружаются в память, а `capabilities` возвращает `diarization: false`, `diarization_build: true`, `diarization_enabled: false`, `diarization_reason: "disabled_by_config"`.
- Если модели отсутствуют на диске или не инициализировались, воркер не падает — он продолжает принимать обычные ASR-задачи и сообщает `diarization_reason: "models_missing"` или `"init_failed"`.
- При включённой диаризации и прохождении инициализации воркер сообщает `diarization: true`, `diarization_reason: null`.

### Уровень 3 — Master API (`backend`) и Frontend

- В Master задаётся глобальный feature flag:
  ```env
  DIARIZATION_FEATURE_ENABLED=false
  ```
- При отправке задачи с `diarizationEnabled=true`:
  - Если `DIARIZATION_FEATURE_ENABLED=false` → HTTP `400 Bad Request` (`code: "DIARIZATION_DISABLED"`), загруженный файл сразу удаляется с диска.
  - Если флаг включён, но нет ни одного онлайн-воркера с `capabilities.diarization === true` → HTTP `503 Service Unavailable` (`code: "DIARIZATION_UNAVAILABLE"`), файл также очищается.
- `TaskScheduler` маршрутизирует задачи с диаризацией **только** на воркеры с `capabilities.diarization === true`.
- `GET /api/v1/workers/capabilities` и `GET /api/health` отдают актуальное состояние (`diarizationAvailable`, `diarizationFeatureEnabled`, `diarizationReason`), по которому Frontend автоматически отключает переключатель диаризации с понятной подсказкой.

## Поведение сегментов без диаризации

Даже когда диаризация выключена, пайплайн Silero VAD формирует массив `extended_result.segments` с таймкодами (`start`, `end`, `speaker: "Спикер 1"`, `text`). Это гарантирует работу интерактивного аудиоплеера и экспорта субтитров `.srt` / `.vtt` в любых режимах.

## Ресурсы при включении CPU-диаризации

Модели сегментации и эмбеддингов увеличивают потребление RAM и CPU. При включении `DIARIZATION_ENABLED=true` рекомендуется поднять лимиты в `.env` и `worker/.env`:

- `WORKER_MAX_MEMORY_MB`: от `2048` до `3072` МБ (вместо `1536` МБ для чистого ASR)
- `WORKER_DOCKER_MEM_LIMIT`: `3072m` (с запасом поверх `WORKER_MAX_MEMORY_MB`)
- `WORKER_MAX_CPU_CORES` / `WORKER_DOCKER_CPUS`: `4` для комфортного RTF на длинных записях

## Эталонный регрессионный набор (`testdata/fid/`)

В каталоге [`testdata/fid/`](../testdata/fid/) сохранены 7 эталонных JSON-фикстур телефонных звонков (метаданные и проверки качества разделения реплик) для валидации регрессии при настройке диаризации и локальных бенчмарках через `transcribe-cli`:

```bash
cd worker
./transcribe-cli --audio /path/to/call.mp3 --models-dir ./models --diarization --num-speakers 2 --json
```

## Принципы качества (что НЕ делать)

1. **Не добавлять лексические эвристики под конкретные фразы компаний** — это приводит к оверфиту на текущий набор звонков и ломает новые домены.
2. **Не ломать ASR-сегментацию чрезмерно мелким разбиением** — короткие фрагменты ухудшают качество GigaAM v4; используйте оптимальное окно Silero VAD (`MAX_SEGMENT_SEC=25`, `VAD_MIN_SILENCE_SEC=0.35`, `VAD_MIN_SPEECH_SEC=0.25`).
3. **Для определения ролей `operator`/`client` без оверфита** используйте акустические voiceprint-профили операторов — см. [`VOICEPRINT.md`](VOICEPRINT.md).
4. **Не превышать лимиты памяти** — воркер автоматически отклоняет новые офферы (`task_reject` с причиной `memory_limit`), когда RSS достигает `MEMORY_ADMISSION_LIMIT_PCT` (по умолчанию `85%`).
