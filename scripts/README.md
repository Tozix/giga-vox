# Batch Transcribe — скрипт нагрузочного тестирования

Отправляет аудиофайлы на API Giga-Vox (GigaAM v4 CPU) и собирает статистику по транскрибации.

## Настройка

Создайте `scripts/.env` и укажите параметры:

```env
API_URL=http://localhost:3000/api/v1
API_TOKEN=ваш_api_токен
MODEL=v4_rnnt
PUNCTUATION_MODE=basic
SPEAKER_MODE=fixed_2
SUBMIT_CONCURRENCY=5
```

Аудиофайлы положите в `test_audio/` (в корне репозитория) или укажите `AUDIO_DIR`.

Поддерживаемые форматы: `.wav`, `.mp3`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`, `.wma`, `.webm`.

## Установка (Node.js 24+)

```bash
cd scripts
npm install
```

## Запуск

```bash
npm run batch-transcribe -- <режим> <диаризация>
```

| Аргумент       | Значения  | Описание                                                                                 |
| -------------- | --------- | ---------------------------------------------------------------------------------------- |
| `<режим>`      | `seq`     | Последовательная отправка                                                                |
|                | `par`     | Параллельная отправка (нагрузочный тест)                                                 |
| `<диаризация>` | `without` | Без диаризации (режим CPU-only по умолчанию)                                             |
|                | `with`    | С диаризацией (требует `DIARIZATION_FEATURE_ENABLED=true` и воркер с `diarization=true`) |

### Примеры

```bash
# Последовательно, без диаризации (GigaAM v4 RNN-T ONNX INT8)
npm run batch-transcribe -- seq without

# Параллельно, без диаризации
npm run batch-transcribe -- par without

# Параллельно, 20 одновременных отправок, с диаризацией
SUBMIT_CONCURRENCY=20 npm run batch-transcribe -- par with
```

## Итоговый отчёт

После завершения скрипт выводит:

- Количество файлов (отправлено / успешно / с ошибками)
- Общую длительность всех аудиозаписей
- Суммарное время обработки (`processingTime` по задачам)
- Реальное время работы скрипта (wall-clock)
- RTF (Real-Time Factor) и суммарную пропускную способность
