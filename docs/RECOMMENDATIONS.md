# Технические рекомендации — giga-vox

> Составлено по итогам аудита (ветка `ref24`, май 2026). Все находки —
> file-grounded со ссылками на конкретные строки. Приоритеты по
> воздействию × усилию. Диаризация вынесена в [DIARIZATION.md](DIARIZATION.md).

## Содержание

- [1. Security](#1-security)
- [2. Воспроизводимость (CI/build)](#2-воспроизводимость-cibuild)
- [3. БД / Prisma / гонки шедулера](#3-бд--prisma--гонки-шедулера)
- [4. Архитектура и сложность](#4-архитектура-и-сложность)
- [5. Тесты](#5-тесты)
- [6. Конфигурация и `.env`](#6-конфигурация-и-env)
- [7. Продуктовые фичи](#7-продуктовые-фичи)
- [8. Приоритизированный backlog](#8-приоритизированный-backlog)

---

## 1. Security

### 1.1. Дефолтный секрет воркера 🔴 critical
**Файл:** [worker/config/config.py:460](../worker/config/config.py#L460)

```python
NODE_TOKEN = os.getenv("NODE_TOKEN", "change_me_node_secret")
```

Если в проде `NODE_TOKEN` не переопределён — любой может представиться
воркером и получать задачи на транскрибацию (с доступом к `audioUrl`).

**Рекомендация:** fail-fast при старте, если значение = `"change_me_node_secret"`
ИЛИ окружение похоже на прод (`NODE_ENV=production` / `IS_DOCKER`):
```python
if NODE_TOKEN == "change_me_node_secret" and IS_DOCKER:
    raise SystemExit("NODE_TOKEN must be set in production")
```
Альтернативно — не задавать дефолт вовсе и падать на отсутствии переменной.

### 1.2. Потенциальный SSRF при скачивании аудио 🟡 medium
**Файлы:**
- [worker/services/giga_am.py:134](../worker/services/giga_am.py#L134) (`download_audio`)
- [worker/scripts/evaluate_diarization_quality.py:119](../worker/scripts/evaluate_diarization_quality.py#L119) (`urlretrieve`)

Воркер скачивает аудио по `audioUrl` из задачи без проверки схемы/хоста.
Через создание задачи можно дёргать `http://169.254.169.254/...` (метадата
AWS/GCP) или внутренние адреса. Возможна утечка через side-channel (тайминги
ответов воркера) даже если содержимое не парсится.

**Рекомендация:**
- Allow-list схем: только `http`/`https`.
- Allow-list хостов (через env `AUDIO_URL_ALLOWED_HOSTS`).
- Запрет приватных IP (RFC1918, link-local, metadata IP).
- Таймауты на коннект и на скачивание (сейчас бесконечные).
- Лимит размера ответа (например, 200 МБ).

### 1.3. Загрузка файлов — лимиты MIME/размера 🟡 medium
**Файл:** [backend/src/modules/tasks/models/create-task.dto.ts](../backend/src/modules/tasks/models/create-task.dto.ts)

multer без явных ограничений в DTO. Проверьте, что в контроллере/глобально
есть:
- `FileInterceptor` с `limits: { fileSize: ... }`.
- `ParseFilePipeBuilder().addFileTypeValidator({ fileType: /(mp3|wav|ogg|m4a|flac)/i })`.

### 1.4. Анонимные задачи 🟡 medium
**Файл:** [backend/prisma/schema.prisma:50](../backend/prisma/schema.prisma#L50)
(`tokenId String?` — опционален.)

`tokenId` опционален в схеме. Подтвердите, что:
- Публичный endpoint `POST /tasks` ВСЕГДА требует токен через `@UseGuards`.
- Опциональность нужна только для внутренних/админских вызовов.

### 1.5. Положительное (что уже сделано)
- Helmet, `@nestjs/throttler`, JWT (passport-jwt), bcrypt, `class-validator` DTO,
  Swagger. Хорошая базовая гигиена. Secrets в env, `.env`/`.env.*` в `.gitignore`,
  `worker/models` тоже в `.gitignore`.

---

## 2. Воспроизводимость (CI/build)

### 2.1. `git+https` без пина коммитов 🔴 critical для ML
**Файл:** [worker/requirements.txt:5,22,26](../worker/requirements.txt#L5)

```
git+https://github.com/salute-developers/GigaAM.git
git+https://github.com/narcotic-sh/senko.git
git+https://github.com/wenet-e2e/wespeaker.git
```

Любая пересборка может вытащить другую версию модели/кода. Сегодняшний
FID 0.889 завтра может стать другим без вашего участия.

**Рекомендация:** запинить на конкретный коммит:
```
git+https://github.com/salute-developers/GigaAM.git@<sha>
git+https://github.com/narcotic-sh/senko.git@<sha>
git+https://github.com/wenet-e2e/wespeaker.git@<sha>
```
Команда для получения текущих SHA:
```bash
for repo in salute-developers/GigaAM narcotic-sh/senko wenet-e2e/wespeaker; do
  echo -n "$repo "; git ls-remote https://github.com/$repo HEAD | cut -f1
done
```

senko есть и на PyPI (`senko==0.1.0`) — можно использовать pinned PyPI вместо git.

### 2.2. `.dockerignore` / артефакты
В `git status` стабильно появляется `worker/config/__pycache__/config.cpython-312.pyc`
как modified. Файл закоммичен, но `.gitignore` его игнорирует. Это означает он
попал в репо до игнора и теперь шумит при каждом изменении.

**Рекомендация:** `git rm --cached worker/config/__pycache__/config.cpython-312.pyc`,
коммит "chore: untrack pycache artifact". И проверить, что в `worker/.dockerignore`
есть `__pycache__/`.

### 2.3. Образ воркера — мульти-стейдж
GigaAM из git + torch CPU + onnx + wespeaker — это многогигабайтные deps.
В `worker/Dockerfile` / `Dockerfile.gpu` проверьте мульти-стейдж сборку
с отдельным runtime-стейджем без build-tools и git. Сокращает образ и
attack surface.

---

## 3. БД / Prisma / гонки шедулера

### 3.1. Гонки в `acceptOffer` / `completeTask` 🟠 medium-high
**Файлы:**
- [backend/src/modules/workers/services/task.scheduler.ts](../backend/src/modules/workers/services/task.scheduler.ts) (`acceptOffer`, ~24 строки)
- [backend/src/modules/tasks/services/tasks.service.ts](../backend/src/modules/tasks/services/tasks.service.ts) (`completeTask`, `failTask`)

Шедулер offer→accept с TTL 30 с — паттерн правильный. Нужно подтвердить,
что переход PENDING→PROCESSING выполняется **атомарным условным
update'ом** (`updateMany where status=PENDING and assignedNodeId=?`), а не
read-then-write. Иначе при гонке двух Master-инстансов возможна
двойная выдача задачи двум воркерам.

**Рекомендация:**
- Прочитать тела `acceptOffer` / `completeTask` (528 строк в TasksService),
  убедиться в `prisma.transcriptionTask.updateMany({ where: { taskId, status: PENDING }, data: ... })` с проверкой `count === 1`.
- Если стоят несколько Master-инстансов — добавить транзакцию с advisory lock
  (`SELECT pg_advisory_xact_lock`) на `taskId` для критических переходов.

### 3.2. `TaskEvent` FK без `onDelete` 🟡 medium
**Файл:** [backend/prisma/schema.prisma:109](../backend/prisma/schema.prisma#L109)

```prisma
task TranscriptionTask @relation(fields: [taskId], references: [taskId])
```

Без `onDelete: Cascade` удаление задачи упрётся в FK constraint (или создаст
сироты). Также FK ссылается на `taskId` (unique non-PK), а не PK `id` — работает,
но нестандартно для Prisma.

**Рекомендация:**
- Явно задать политику: `onDelete: Cascade` (события удаляются вместе с задачей)
  или `Restrict` (запрет удаления, если есть события).
- Решить, нужны ли `TaskEvent` после удаления задачи (компл. аудит логи) —
  если да, лучше денормализовать (хранить snapshot полей задачи в событии).

### 3.3. `extendedResult`/`taskParams` — бесструктурные JSON 🟢 low
**Файл:** [backend/prisma/schema.prisma:59,72](../backend/prisma/schema.prisma#L59)

Удобно для гибкости, но без версионирования схемы при изменении формата
старые задачи становятся нечитаемыми.

**Рекомендация:**
- Класть в JSON `"_schema_version": 1` (явно).
- Иметь Zod/class-validator схему результата в коде; валидировать на чтении
  (особенно перед отдачей через API).

### 3.4. `datasource db` без `url` в schema
**Файл:** [backend/prisma/schema.prisma:5](../backend/prisma/schema.prisma#L5)

Используется `@prisma/adapter-pg` (driver adapter v7+) — `url` берётся из
кода. Документируйте это в `backend/README.md` чтобы не запутать новичков.

---

## 4. Архитектура и сложность

### 4.1. Гигантский класс диаризации 🟡 medium (рефакторинг)
**Файл:** [worker/services/speaker_diarization.py](../worker/services/speaker_diarization.py)
— **3 511 строк, один класс, ~70 методов**.

Смешано: загрузка/препроцессинг аудио, профилирование, выбор backend, кластеризация,
refinement, ASR↔спикер mapping, эвристики разбиения, нормализация.

**Рекомендация (по согласованию):** декомпозиция на:
- `AudioPreparation` (resample, normalize, channel handling).
- `DiarizationBackend` (senko / wespeaker / pyannote — Strategy pattern).
- `AutoRouter` (probe + scoring).
- `SegmentRefiner` (sliding-window re-embed).
- `AssignmentService` (`assign_speakers_to_asr_segments` и сплит-логика).
- `OutputBuilder` (`build_output_variants`, `normalize_segments_for_transcript`).

Делать только при наличии безопасной регрессии (golden + reports тулза уже есть).

### 4.2. Лексические эвристики role-labeler 🟡 medium
**Файл:** [worker/services/speaker_role_labeler.py](../worker/services/speaker_role_labeler.py)
— **1 205 строк** русских лексических правил (`_chunk_role_hint` 150 строк,
`_label_callcenter` 154 строки, `_split_callcenter_*`).

Большинство правил универсально-русские (backchannels, вопросы, вежливость),
но есть риск, что некоторые подкручены под конкретные сценарии. Прецедент
оверфита — самый главный риск качества на новых компаниях.

**Рекомендация:**
- Аудит: пройтись по правилам и пометить те, что упоминают конкретные слова
  товаров/услуг/имён.
- Долгосрочно — заменить лексические правила на голосовые отпечатки
  (см. §7.1, voiceprint enrollment).

### 4.3. Огромная конфигурационная поверхность 🟢 low
~80 env-переменных диаризации/VAD/ASR. README/TESTING покрывает не все.

**Рекомендация:** автогенерируемая `docs/CONFIG.md` из docstrings в
`config.py` (можно простым скриптом, который парсит классы и комментарии).

---

## 5. Тесты

### 5.1. Backend почти без тестов 🔴 high risk
**Файлы:** только [backend/src/app.controller.spec.ts](../backend/src/app.controller.spec.ts).

Самый рискованный код — `task.scheduler.ts` (offer/accept/lease, ~172 строки)
и `workers.gateway.ts` (Socket.IO события, ~203 строки) — НЕ покрыт. Любая
правка в шедулере = риск гонок без сетки безопасности.

**Рекомендация:** пирамида тестов:
1. Unit: `TaskScheduler.acceptOffer` с моком PrismaService — проверить
   conditional update.
2. Integration: in-memory/тестовая Postgres (например, `pg-mem` или Testcontainers).
   Сценарии: 2 worker'а пытаются принять одну задачу, lease expiry, recovery
   stuck.
3. E2E: один тест на полный круг через NestJS Test + Socket.IO client.

### 5.2. Worker — нет юнит-тестов на эвристики 🟡 medium
**Файл:** [worker/](../worker/) — нет `tests/`.

`speaker_role_labeler` (1205 строк) и `_split_asr_segment_by_diarization`
(133 строки) тестируются только через тяжёлый интеграционный eval. Регрессии
в эвристиках долго ловятся.

**Рекомендация:** добавить `worker/tests/` с pytest:
- `test_is_backchannel.py` — тест-кейсы для `_is_backchannel_text`.
- `test_split_logic.py` — фикстуры с synthetic segments + boundary cases.
- `test_load_golden.py` — формат per-call отчётов.
Запускать в CI отдельно от тяжёлого eval (без моделей).

### 5.3. Golden eval — добавить в CI
**Файл:** [worker/scripts/diarization_quality_gate.sh](../worker/scripts/diarization_quality_gate.sh)

Использовать как обязательный CI step на любую правку `worker/services/`:
порог `0.95` для мягкого фразового gate уже зафиксирован. После применения
[DIARIZATION.md](DIARIZATION.md) `.env` diff он должен зеленеть.

---

## 6. Конфигурация и `.env`

### 6.1. Дефолт ≠ протестированный профиль 🟡 medium
**Файл:** [worker/config/config.py](../worker/config/config.py)

- `MODEL_TYPE` default `v2_rnnt` (стр.78), а TESTING.md и `.env` используют `v3_e2e_rnnt`/`v3_e2e_ctc`.
- `ROLE_LABELING_MODE` default `none` (стр.272), а реально нужен `callcenter`.
- `PREPROCESSING_PROFILE` default `minimal` — для телефонных звонков должен быть `telephony`.

«Из коробки» прод получит заметно худший результат, чем то, что вы видели в тестах.

**Рекомендация:** изменить дефолты в `config.py` для всех трёх (если это
действительно прод-режим). Альтернатива — `worker/.env.recommended` файл
с проверенными значениями и инструкцией копировать.

### 6.2. `load_dotenv(override=True)` — ловушка
**Файл:** [worker/config/config.py:27](../worker/config/config.py#L27)

Любые env-переменные, переданные процессу, перетираются значениями из `.env`.
Это критично знать для CI, debug-прогонов, контейнерных override'ов и т.д.

**Рекомендация:** документировать в README/AGENTS, что под Docker рекомендуется
`DOCKER_ENV=true` или удалить override-режим вообще (стандартная практика —
process env > .env).

---

## 7. Продуктовые фичи

Логично вытекают из текущего продукта и дадут качественный скачок без оверфита.

### 7.1. Voiceprint enrollment операторов ⭐ high impact
Операторов мало, они повторяются между звонками. Однократно собрать эталонные
эмбеддинги (10-30 с речи на оператора) → роль «менеджер/клиент» определяется
**акустически** и почти безошибочно, без лексических правил
(`speaker_role_labeler.py` можно постепенно тонко настроить под voiceprint и
сильно сократить).

**MVP:**
- Таблица `OperatorVoiceprint { id, operatorName, embedding bytea, ... }`.
- Скрипт `worker/scripts/enroll_operator.py <name> <audio>` (использует уже
  установленный wespeaker/senko для эмбеддинга).
- В diarize() после получения 2 кластеров — сравнить их центроиды с известными
  voiceprint'ами оператора этой компании; пометить ближайший как `operator`,
  другой как `client`.

### 7.2. Детекция перекрытий речи (overlap) ⭐ medium impact
В телефонии часто говорят одновременно — сейчас это источник склеек. pyannote
community-1 (даже если она в целом схлопывает на 8 кГц) имеет отдельную
`overlapped_speech_detection` модель, которую можно использовать **только для
оверлап-меток**, не для основной диаризации.

### 7.3. Per-company лексикон для ASR (норм-словарь) ⭐ medium impact
**Файл:** [worker/services/asr_lexicon_normalizer.py](../worker/services/asr_lexicon_normalizer.py)

Адреса (Пискунова 136), названия ЖК, продукты, имена — ASR их искажает. Сейчас
нормализация общая. Завести `worker/test_data/lexicons/<company>.yml`:
```yaml
substitutions:
  - { from: "Писунова", to: "Пискунова" }
  - { from: "ЖК Симя", to: "ЖК Семья" }
named_entities:
  - "Альфа Девелопмент"
  - "Тихоокеанская"
```
Норм-словарь применяется после ASR, только для конкретной компании
(по `companyId` из задачи). Это **не оверфит модели** — это пост-процессинг по
данным, которыми управляет пользователь, как и reports/ для тестов.

### 7.4. Бизнес-слой поверх транскрипта ⭐ high impact
- **Суммаризация** звонка (LLM).
- **Извлечение** этапа сделки / возражений / намерения / следующего шага.
- **Скоринг лида** автоматически.
- **Авто-теги** в CRM.
Для колл-центра недвижимости/услуг — прямой ROI.

### 7.5. Редакция PII 🟡 compliance
Маскировать в `extendedResult` телефонные номера, ФИО, ИНН/паспорта (regex на
текст). Хранить отдельно зашифрованный полный текст для legal-нужд.

### 7.6. Word-level confidence в UI 🟢 nice to have
Сейчас в `extendedResult` confidence не хранится. Если GigaAM RNNT/CTC даёт
per-token confidence — собирать в `segments[i].words[].conf`, в UI подсвечивать
слова с `conf < 0.5`. Помогает операторам быстрее ревьюить.

### 7.7. Прод-метрики качества (наблюдаемость)
Сейчас агрегированных метрик качества по реальному потоку нет — деградацию вы
заметите по жалобам. Завести Prometheus/log-aggregation метрики:
- `transcription_diar_speaker_changes_per_min` (histogram).
- `transcription_warning_count{type="single_speaker_only|text_loss|too_long_segments"}` (counter).
- `transcription_processing_time_seconds{stage=...}` (histogram, есть в
  `extendedResult.stage_timing`).

---

## 8. Приоритизированный backlog

Сортировка: воздействие × лёгкость.

| Приоритет | Задача | Раздел | Усилие |
|---|---|---|---|
| **P0** | Применить `.env` diff из [DIARIZATION.md](DIARIZATION.md) | dia | 5 минут |
| **P0** | `NODE_TOKEN` fail-fast при дефолтном значении | §1.1 | 30 минут |
| **P0** | Пин git-зависимостей в `requirements.txt` | §2.1 | 30 минут |
| **P1** | SSRF guard для `audioUrl` (allow-list + лимиты) | §1.2 | 2-4 часа |
| **P1** | Подтвердить атомарность `acceptOffer` / `completeTask` | §3.1 | 2 часа аудита + правки |
| **P1** | Воркер-юнит-тесты на эвристики (`_is_backchannel`, split) | §5.2 | 1-2 дня |
| **P2** | Backend юнит/integration тесты на шедулер | §5.1 | 3-5 дней |
| **P2** | `TaskEvent` `onDelete` политика | §3.2 | 1 час + миграция |
| **P2** | `worker/.env.recommended` файл | §6.1 | 30 минут |
| **P2** | `untrack` `__pycache__/config.cpython-312.pyc` | §2.2 | 5 минут |
| **P3** | Voiceprint enrollment (MVP) | §7.1 | 1-2 недели |
| **P3** | Per-company лексикон | §7.3 | 3-5 дней |
| **P3** | Декомпозиция `speaker_diarization.py` | §4.1 | 1-2 недели (под безопасный регресс-набор) |
| **P4** | Overlap detection через pyannote | §7.2 | 1 неделя |
| **P4** | Бизнес-слой над транскриптом (суммаризация/скоринг) | §7.4 | продуктовый roadmap |

---

> Любые сомнения по приоритетам/формулировкам — открывайте issue или правьте
> этот файл (он живой). Все находки в файле — file-grounded (со ссылками на
> строки кода), не выдумки.
