# Voiceprint-идентификация операторов (Go CPU Worker)

Акустическое определение ролей `operator` / `client` на основе голосовых эмбеддингов без лексических эвристик. Фича **выключена по умолчанию** (`VOICEPRINT_ENABLED=false`) и работает только поверх опциональной CPU-диаризации (`ENABLE_DIARIZATION=true` + `DIARIZATION_ENABLED=true`).

## Зачем это нужно

В колл-центрах одни и те же операторы участвуют в десятках звонков ежедневно. Вместо хрупких словарных правил («здравствуйте», «подскажите») воркер сравнивает акустический эмбеддинг каждого кластера диаризации с зарегистрированными эталонными эмбеддингами операторов компании по косинусному сходству (cosine similarity).

## Архитектура в Go-воркере

- **Извлечение эмбеддингов**: `sherpa-onnx-go/v2` (`SpeakerEmbeddingExtractor` на CPU-модели `3dspeaker`, ONNX), компилируется с `-tags diarization` (`worker/internal/diarization/sherpa.go`).
- **Хранилище и матчинг**: `worker/internal/diarization/voiceprints.go` (`VoiceprintStore`).
  - При старте воркер загружает все `*.json` файлы из каталога `VOICEPRINT_DIR` (по умолчанию `/app/voiceprints`).
  - Эмбеддинги автоматически L2-нормализуются при загрузке.
  - Из `audio_url` задачи извлекается `company_id` по регулярному выражению `company[_\-]([a-f0-9\-]{8,})` (если `company_id` не найден — используется общий пул профилей, если он загружен).
  - Кластер, набравший наилучшее косинусное сходство `>= VOICEPRINT_THRESHOLD` (по умолчанию `0.55`), получает роль `operator`, остальные кластеры — `client`.
- **Безопасный fallback**: отсутствие директории, пустой каталог или ошибка парсинга отдельного JSON-файла не останавливают обработку задач — в логах фиксируется предупреждение (`slog.Warn`), а сегменты возвращаются со стандартными метками спикеров.

## Формат файла voiceprint

Один JSON-файл на компанию в каталоге `worker/voiceprints/<company_id>.json`:

```json
{
  "company_id": "807893f9-904e-4e10-8354-5122e8776bd1",
  "operators": [
    {
      "name": "Мария",
      "embedding": [0.0123, -0.0456, 0.0789]
    }
  ]
}
```

> **Важно:** реальные файлы `worker/voiceprints/*.json` являются биометрическими данными и исключены из Git в [`.gitignore`](../.gitignore) (в репозитории хранится только `worker/voiceprints/.gitkeep`).

## Включение в Docker

1. Убедитесь, что образ воркера собран с поддержкой диаризации и скачаны модели `3dspeaker`:
   ```bash
   ENABLE_DIARIZATION=true docker compose -f docker-compose.worker.yml up -d --build
   ```
2. В [`docker-compose.worker.yml`](../docker-compose.worker.yml) каталог `./worker/voiceprints:/app/voiceprints` уже примонтирован — разместите файлы `<company_id>.json` в `./worker/voiceprints/` на хосте.
3. В `worker/.env` включите диаризацию и voiceprint matching:
   ```env
   DIARIZATION_ENABLED=true
   VOICEPRINT_ENABLED=true
   VOICEPRINT_DIR=/app/voiceprints
   VOICEPRINT_THRESHOLD=0.55
   ```
4. В `.env` на Master включите глобальный feature-flag диаризации:
   ```env
   DIARIZATION_FEATURE_ENABLED=true
   ```
5. Перезапустите воркер:
   ```bash
   docker compose -f docker-compose.worker.yml restart worker
   ```

Проверить, что воркер активировал voiceprints, можно через `GET /api/v1/workers` — в поле `capabilities` у активной ноды появятся `"diarization": true` и `"voiceprints": true`.

## Privacy и эксплуатация

- **Хранение**: voiceprint-эмбеддинги храните отдельно от Git и основной БД (зашифрованный том или защищённое хранилище артефактов) с контролем доступа.
- **Удаление**: для отзыва профиля оператора удалите его запись из `<company_id>.json` (или файл целиком) и перезапустите воркер.
- **Совместимость эмбеддингов**: эмбеддинги должны быть получены той же моделью `3dspeaker` ONNX, которую использует Go-воркер (`download-models --diarization`); размерность и домен векторов разных моделей несовместимы.

## Связанные документы

- [DIARIZATION.md](DIARIZATION.md) — 3-уровневая опциональная диаризация и требования к ресурсам.
- [PROD_UPGRADE.md](PROD_UPGRADE.md) — порядок обновления продакшена и проверки после деплоя.
