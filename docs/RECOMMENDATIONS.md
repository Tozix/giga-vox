# Технические рекомендации и статус аудита — Giga-Vox

Документ фиксирует результаты модернизации безопасности, надёжности и архитектуры стека (Go 1.26 CPU-only воркер, NestJS 12 + Prisma 7.10.1 + raw WebSocket `/ws/node`, React 19.3 + Vite 8.4), а также актуальный backlog дальнейших улучшений.

---

## 1. Выполненные меры безопасности и надёжности

### Безопасность (Security)
- **Fail-fast валидация секретов**: Master (`NODE_ENV=production`) и Go-воркер (`ENVIRONMENT=production`) отказываются запускаться при слабых, коротких или дефолтных значениях `JWT_SECRET`, `NODE_TOKEN`, `ADMIN_PASSWORD`.
- **Constant-time сравнение секретов**: проверка `NODE_TOKEN` и пароля администратора выполняется через `crypto.timingSafeEqual`.
- **Никаких токенов в query-параметрах**: `/ws/node`, `/api/internal/files/:taskId` и SSE-потоки (`/api/v1/transcription/events`, `/api/v1/transcription/task/:taskId/events`) используют исключительно `Authorization: Bearer ...`.
- **RBAC и отзыв токенов**: `RolesGuard` защищает админские маршруты (`/api/v1/admin/tokens`, `POST /api/v1/workers`, `GET /api/v1/transcription/all`); `JwtStrategy` проверяет `Token.isActive` в БД на каждом запросе; не-админские токены изолированы по `tokenId`.
- **Защита файлов от path traversal**: `InternalController` и аудио-стриминг проверяют, что `path.resolve(filePath)` строго лежит внутри `UPLOAD_DIR`.
- **SSRF-защита в Go-воркере**: `internal/audio/downloader.go` валидирует IP-адреса в `net.Dialer.Control` после DNS-резолва (защита от DNS-rebinding), всегда блокирует cloud metadata / link-local / unspecified, поддерживает `AUDIO_URL_ALLOW_PRIVATE` (с авто-разрешением хоста Master) и `AUDIO_URL_ALLOWED_HOSTS`, перепроверяет до 5 редиректов, ограничивает объём `io.LimitReader` и удаляет временные файлы через `defer os.Remove`.
- **Контейнеры без root и без хардкода паролей**: `worker/Dockerfile`, `backend/Dockerfile`, `frontend/Dockerfile` используют non-root пользователей; `docker-compose.yml` требует `POSTGRES_PASSWORD` из `.env`, Adminer вынесен в `profiles: ["debug"]`.

### Надёжность, планировщик и ресурсы
- **Чистый WebSocket `/ws/node` с multi-socket safety**: узел переходит в `OFFLINE` только при закрытии последнего активного сокета.
- **Атомарный планировщик и `TaskEvent`**: исправлен ghost-node bug, добавлена capability-маршрутизация диаризации, ограничение `maxAttempts` с терминальным `FAILED`, запись реальных событий `TaskEvent` (`CREATED`, `ASSIGNED`, `REASSIGNED`, `COMPLETED`, `FAILED`, `LEASE_EXPIRED`), эндпоинт `POST /api/v1/transcription/task/:taskId/retry` и автоматическая очистка осиротевших файлов в `UPLOAD_DIR`.
- **Prisma-миграция**: добавлены `onDelete: Cascade` для `TaskEvent.task` и `WorkerNode.capabilities` (`JSONB`).
- **Жёсткие лимиты CPU/RAM/RSS в воркере**: `WORKER_MAX_CPU_CORES`, `MAX_CONCURRENT_JOBS`, `ONNX_NUM_THREADS`, `FFMPEG_THREADS`, `debug.SetMemoryLimit(75%)`, мониторинг `/proc/self/statm` с `task_reject` (`memory_limit`/`busy`) и Docker cgroups (`cpus`, `mem_limit`, `memswap_limit`).
- **Покрытие тестами и чистый линт**: Go unit-тесты с `-race`, NestJS Jest-тесты, 0 ESLint ошибок/предупреждений и отсутствие `any` в backend и frontend.

---

## 2. Актуальный Backlog (дальнейшее развитие)

| Приоритет | Направление | Описание |
| --- | --- | --- |
| **P1** | **Prometheus / OpenTelemetry метрики** | Экспорт `/metrics` из Master и воркеров: длительность стадий (`downloading`, `converting`, `vad`, `diarization`, `transcribing`), RTF, `task_reject{reason}`, RSS/CPU. |
| **P1** | **CLI-инструмент регистрации voiceprints на Go** | Добавить в `worker/cmd/` субкоманду для генерации/обновления `worker/voiceprints/<company_id>.json` из аудиосэмплов моделью `3dspeaker` напрямую. |
| **P2** | **Версионирование JSON-схемы `extendedResult`** | Добавить явное поле `_schema_version` и валидацию на границе API при эволюции формата сегментов/ролей. |
| **P2** | **Advisory locks для HA-кластера Master** | При запуске нескольких реплик Master добавить `pg_advisory_xact_lock` вокруг критических переходов `TaskScheduler` и вынести pub/sub SSE в общий канал (PostgreSQL `LISTEN/NOTIFY` или Redis). |
| **P2** | **Per-company словарь нормализации ASR** | Пост-процессинг доменных имён, адресов и брендов по пользовательскому словарю компании без оверфита акустических моделей. |
| **P3** | **Редакция PII (compliance)** | Опциональное маскирование телефонов, ФИО и паспортных данных в публичном представлении транскрипта. |
| **P3** | **Word-level timestamps и confidence** | Расширение вывода `segments[].words[]` с подсветкой слов с низкой уверенностью в веб-студии. |
| **P4** | **Бизнес-слой аналитики звонков** | Суммаризация, извлечение возражений/этапов сделки и интеграция webhook-уведомлений в CRM. |

---

## Связанные документы

- [DIARIZATION.md](DIARIZATION.md) — 3-уровневая опциональная диаризация и FID-фикстуры (`testdata/fid/`).
- [VOICEPRINT.md](VOICEPRINT.md) — акустические voiceprint-профили операторов.
- [PROD_UPGRADE.md](PROD_UPGRADE.md) — чек-лист продакшен-деплоя.
