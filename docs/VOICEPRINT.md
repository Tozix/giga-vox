# Voiceprint enrollment операторов

> Универсальная фича для качественного скачка точности роли operator/client
> **без оверфита и без правки моделей**. Default **off** — пайплайн работает
> как раньше, пока вы не зарегистрируете voiceprint'ы и не выставите флаг.

## Зачем

В колл-центрах **операторы повторяются между звонками**: одна и та же Мария
говорит с десятками клиентов в неделю. Текущий [`speaker_role_labeler.py`](../worker/services/speaker_role_labeler.py)
определяет роль через лексические правила (1 205 строк русских эвристик:
«подскажите», «здравствуйте», «вас интересует» и т.п.). Это работает на
типичных русскоязычных колл-центрах, но:
- хрупко (новая компания/индустрия может сломать правила),
- по сути ОДИН ИЗ ВИДОВ ОВЕРФИТА — под лексику конкретных скриптов.

Voiceprint enrollment решает иначе: единожды записываем **голосовой эмбеддинг
оператора** (10-30 секунд его речи), и далее роль определяется **акустически**
— сравнением эмбеддингов кластеров диаризации с эталоном. Никаких правил под
слова, работает на любом скрипте/индустрии.

## Архитектура

```
                    ┌─────────────────────────┐
                    │ worker/voiceprints/     │
                    │  <company_id>.json      │  ← один файл на компанию
                    └─────────────────────────┘
                                ↑
              ┌─────────────────┴──────────────────┐
              │                                    │
   enroll_operator.py (CLI)               VoiceprintService
   (раз в жизни оператора)                (вызывается в runtime)
              │                                    │
              ▼                                    ▼
   wespeaker ResNet221_LM             wespeaker ResNet221_LM
   (extract embedding)         ↔     (extract embedding for
              │                       каждого кластера диаризации)
              ▼                                    │
       embedding[256] L2-norm                     ▼
                                       cosine similarity vs voiceprints
                                                  │
                                       speaker_id → operator name (если match ≥ threshold)
                                                  │
                                                  ▼
                                       voiceprint_role_hints
                                                  │
                                                  ▼
                                       SpeakerRoleLabeler перекрывает лексические правила
```

**Хранение:** [`worker/voiceprints/<company_id>.json`](../worker/voiceprints/)
— один файл на компанию. Формат:

```json
{
  "company_id": "807893f9-904e-4e10-8354-5122e8776bd1",
  "model": "wespeaker-english-resnet221",
  "embedding_dim": 256,
  "operators": [
    {
      "name": "Мария",
      "embedding": [0.123, -0.456, ...],
      "samples_count": 1,
      "enrolled_at": "2026-05-26T12:34:56+00:00"
    }
  ]
}
```

Эти файлы **в репо не коммитятся** ([`.gitignore`](../.gitignore) исключает их
— это приватные голосовые данные). Хранятся локально на дисках воркеров или
монтируются в контейнер.

## Workflow для админа

### 1. Подготовить аудиосэмпл оператора

10-30 секунд чистой речи оператора (без фоновых голосов). Можно:
- Сделать отдельную запись («скажите пожалуйста несколько предложений на эту тему...»).
- Вырезать из реального звонка участок, где явно говорит только оператор
  (через `--range <start> <end>`).
- Использовать несколько сэмплов из разных звонков — эмбеддинги усреднятся
  (более устойчивый voiceprint).

### 2. Зарегистрировать voiceprint

В контейнере (прод/Docker):

```bash
# Положить аудиосэмпл туда, куда смонтирован volume (см. §3 — Volume mount).
# В дефолтном compose worker/voiceprints/ примонтирован в /app/voiceprints,
# отдельной точки для samples нет — проще скопировать файл внутрь контейнера:
docker compose -f docker-compose.worker.yml cp /path/to/maria-sample.mp3 worker:/tmp/maria.mp3

# Один сэмпл — весь файл = речь оператора
docker compose -f docker-compose.worker.yml exec worker python scripts/enroll_operator.py \
  --company 807893f9-904e-4e10-8354-5122e8776bd1 \
  --name "Мария" \
  --audio /tmp/maria.mp3

# Несколько сэмплов — усреднение (более устойчивый voiceprint)
docker compose -f docker-compose.worker.yml exec worker python scripts/enroll_operator.py \
  --company ... --name "Мария" \
  --audio /tmp/call1.mp3 /tmp/call2.mp3 /tmp/call3.wav

# Вырезать только нужный интервал
docker compose -f docker-compose.worker.yml exec worker python scripts/enroll_operator.py \
  --company ... --name "Иван" \
  --audio /tmp/call.mp3 --range 5.0 25.0

# Посмотреть voiceprint'ы компании
docker compose -f docker-compose.worker.yml exec worker python scripts/enroll_operator.py \
  --company ... --list

# Удалить voiceprint
docker compose -f docker-compose.worker.yml exec worker python scripts/enroll_operator.py \
  --company ... --name "Мария" --remove
```

Для локальной разработки (если у вас есть `worker/.venv` для dev-окружения):

```bash
cd worker
.venv/bin/python scripts/enroll_operator.py --company ... --name "Мария" --audio ...
```

`company_id` — это та же UUID-подобная строка, что в `audioUrl` ваших задач
после `company_`:
`https://app.inovatson.ru/storage/audios/uploads/company_807893f9-904e-4e10-8354-5122e8776bd1/...mp3`
                                                       ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

### 3. Volume mount для voiceprints (КРИТИЧНО для прода)

Текущие [`docker-compose.worker.yml`](../docker-compose.worker.yml) и
[`docker-compose.worker.gpu.yml`](../docker-compose.worker.gpu.yml) **не
монтируют** `worker/voiceprints/` — данные внутри контейнера потеряются при
`docker compose down` / restart образа. Добавьте volume:

```diff
 services:
   worker:
     volumes:
       - ./worker/models:/app/models
       - ./worker/models/hf:/root/.cache/huggingface
+      - ./worker/voiceprints:/app/voiceprints
```

После этого `enroll_operator.py` пишет в `/app/voiceprints/<company_id>.json`
внутри контейнера, что соответствует `./worker/voiceprints/<company_id>.json`
на хосте — данные переживут любой restart.

### 4. Включить фичу в воркере

В `worker/.env`:

```bash
VOICEPRINT_ENABLED=true
VOICEPRINT_DIR=/app/voiceprints              # путь ВНУТРИ контейнера
VOICEPRINT_MATCH_THRESHOLD=0.7               # cosine similarity ≥ 0.7 = match
VOICEPRINT_MIN_SPEAKER_DURATION_SEC=1.0      # игнорируем спикеров с <1с речи
VOICEPRINT_MAX_RANGES_PER_SPEAKER=20         # верхний лимит ranges для embed
```

Перезапустить воркер:
```bash
docker compose -f docker-compose.worker.yml restart worker
```

Для локальной разработки `VOICEPRINT_DIR` можно оставить пустым — тогда сервис
использует `worker/voiceprints/` относительно `Config.BASE_DIR`.

### 5. Готово — фича работает автоматически

При каждом новом звонке:
1. Воркер парсит `company_id` из `audioUrl`.
2. Если для компании есть voiceprint'ы в `voiceprints/<company_id>.json`:
   - После диаризации извлекаются эмбеддинги каждого кластера.
   - Сравнение с эталонами → speaker_id, чей эмбеддинг лучше всего матчится
     с voiceprint'ом оператора, помечается `operator`. Остальные = `client`.
3. Если voiceprint'ов нет — пайплайн работает как раньше (лексические правила).

В логах воркера будет:
```
[Voiceprint] Voiceprint hints (company=...): {1: 'operator', 2: 'client'} (raw matches=...)
[Role labeling] применены voiceprint hints для 2 спикер(ов): ...
```

## Безопасность для прода

- Voiceprint NEVER blocks pipeline: любая ошибка `VoiceprintService` ловится
  в `task_executor.py` как non-fatal warning, выполнение продолжается с
  лексическим лейблером.
- Гейт `VOICEPRINT_ENABLED` default `False` — фича включается только явным
  флагом в `.env`.
- Если компании нет в `voiceprints/`, ничего не меняется (legacy lexical labelling).
- Threshold `0.7` консервативный: при low confidence матч просто отсутствует
  → fallback на лексику (а не неправильная роль).

## Privacy и операционные моменты

- **Эмбеддинги — биометрические данные.** В реальном проде:
  - Хранить отдельно от основной БД (например, S3 bucket / encrypted volume).
  - Получать согласие операторов на голосовую регистрацию.
  - Иметь процесс удаления (`--remove`) по запросу оператора (right to be forgotten).
- **Не коммитить в git** (уже в `.gitignore`).
- **Бэкап**: voiceprint-файлы маленькие (~2.5 KB на оператора). Дублировать в
  безопасное хранилище. При потере — переоформить через enrollment, не критично.

## Что замерить после включения

Поскольку у вас 6 ref-звонков **на 5 разных компаниях** и они не покрывают
один и тот же оператор → на текущем golden-наборе эффект voiceprint'ов
**неизмерим**. Но для проверки на проде:

1. Записать voiceprint оператора Марии (ЖК «Семья», Гордо).
2. Сравнить (через сравнение `speaker_text` с/без `VOICEPRINT_ENABLED`)
   корректность роли в реальных её звонках.
3. Можно расширить [`worker/test_data/reports/fid/`](../worker/test_data/reports/fid/)
   несколькими звонками одного и того же оператора — тогда voiceprint
   эффект станет измеримым через regression-gate.

## Когда voiceprint работает плохо

- Очень короткие звонки (оператор говорит <1с) — лимит
  `VOICEPRINT_MIN_SPEAKER_DURATION_SEC` игнорирует таких спикеров.
- Простуда / телефонный шум сильно изменили голос — match similarity упадёт
  ниже threshold → fallback на лексику.
- Один и тот же оператор зарегистрирован у нескольких компаний — каждая
  компания держит свой voiceprint (не смешиваются).
- Многоконференция (3+ говорящих, не оператор+1) — пока выделяется максимум
  один operator (с лучшим match), остальные client.

## Ограничения текущей реализации

- **Модель эмбеддинга = wespeaker (ResNet221_LM, 256-dim)** — используется
  только для voiceprint extraction/matching. Диаризация по-прежнему senko
  (force-senko, см. [DIARIZATION.md](DIARIZATION.md)).
- **Холодный старт wespeaker-модели** при первом звонке с включенной фичей:
  ~3-5 секунд дополнительно. После — модель кэшируется в процессе.
- **Один оператор на звонок** (если их несколько — берём с лучшим match).
- **company_id парсится из audioUrl** регулярным выражением. Если ваш формат
  URL изменится — нужно правка `VoiceprintService.extract_company_id`.

## Связанные документы

- [DIARIZATION.md](DIARIZATION.md) — почему voiceprint — это правильное
  направление и почему он не покрывается метриками на текущих 6 ref-звонках.
- [RECOMMENDATIONS.md §7.1](RECOMMENDATIONS.md) — оригинальное предложение фичи.
- [PROD_UPGRADE.md](PROD_UPGRADE.md) — обновление прода (voiceprint — отдельная
  фича, не требует миграций).
