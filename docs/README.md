# Документация Giga-Vox

| Документ | О чём |
| --- | --- |
| [DIARIZATION.md](DIARIZATION.md) | 3-уровневая опциональная CPU-диаризация (`-tags diarization`, `DIARIZATION_ENABLED`, `DIARIZATION_FEATURE_ENABLED`), модели `sherpa-onnx`, эталонные FID-метаданные в `testdata/fid/` и принципы защиты от оверфита. |
| [VOICEPRINT.md](VOICEPRINT.md) | Акустическое определение роли `operator`/`client` по voiceprint-профилям в Go-воркере (`worker/voiceprints/<company_id>.json`), формат файлов, настройка `VOICEPRINT_ENABLED` и privacy. |
| [PROD_UPGRADE.md](PROD_UPGRADE.md) | Чек-лист обновления продакшена на Go 1.26 CPU-воркер, NestJS 12 + Node 24, raw WebSocket `/ws/node`, Prisma-миграцию, cgroups и fail-fast проверку секретов. |
| [RECOMMENDATIONS.md](RECOMMENDATIONS.md) | Статус выполненных мер безопасности и надёжности (аудит) + актуальный roadmap дальнейших улучшений. |

См. также:
- [`README.md`](../README.md) — обзор архитектуры, очередь задач, бенчмарки CPU и быстрый старт.
- [`backend/README.md`](../backend/README.md) — Master Node (NestJS 12, Prisma 7, REST/WS/SSE маршруты).
- [`frontend/README.md`](../frontend/README.md) — Web Studio (React 19.3, Vite 8.4, TailwindCSS 4.3, 7 экранов).
- [`worker/README.md`](../worker/README.md) — Go 1.26 CPU-воркер (GigaAM v4 INT8, VAD, диаризация, env и замеры).
- [`AGENTS.md`](../AGENTS.md) — команды сборки/тестов, код-стайл и карта окружения.
- [`deploy/README.md`](../deploy/README.md) — настройка Nginx (`/ws/node` + SSE), SSL и деплой контейнеров.
- [`frontend/DESIGN.md`](../frontend/DESIGN.md) — дизайн-система и UI-архитектура фронтенда.
- [`scripts/README.md`](../scripts/README.md) — скрипт пакетного/нагрузочного тестирования `batch-transcribe.ts`.
