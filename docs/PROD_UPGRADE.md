# Обновление прода — что менять в `.env` и compose

> Применимо к коммитам `f5f16b6 → e03ca19 → b9c8931` (ветка `ref24`)
> поверх предыдущего прод-состояния. Backend-кода новых изменений нет, ML-моделей
> тоже — обновление безопасное и быстрое. Все «новые» переменные имеют дефолты
> в коде, поэтому **не обязательны**, но рекомендованы.

## TL;DR — обязательный минимум

В **worker/.env** на каждом воркере поменять 5 значений диаризации
(это и есть весь выигрыш FID 0.800 → 0.889). API/Master не требует изменений
в окружении. Schema БД не менялась — миграции не нужны.

```diff
- DIARIZATION_BACKEND=auto
+ DIARIZATION_BACKEND=senko

- DIARIZATION_REFINE_THRESHOLD_SEC=2.5
+ DIARIZATION_REFINE_THRESHOLD_SEC=1.5
- DIARIZATION_REFINE_WINDOW_SEC=0.75
+ DIARIZATION_REFINE_WINDOW_SEC=0.5
- DIARIZATION_REFINE_SHIFT_SEC=0.25
+ DIARIZATION_REFINE_SHIFT_SEC=0.2
- DIARIZATION_REFINE_MIN_SUBSEG_SEC=0.4
+ DIARIZATION_REFINE_MIN_SUBSEG_SEC=0.3
```

Если у вас GPU-воркеры через `docker-compose.worker.gpu.yml`,
дополнительно см. §3.

---

## 1. Backend (Master API)

### Изменений по сравнению с предыдущим деплоем — **нет**

Текущая ветка не трогала `backend/`. Перезапуск API не требуется. Если всё же
делаете полный rolling-update — проверьте, что **обязательные** переменные
выставлены (иначе приложение упадёт при старте через `getRequiredEnv`):

| Переменная | Тип | Где используется |
|---|---|---|
| `DATABASE_URL` | required | подключение к PostgreSQL |
| `JWT_SECRET` | required | подпись JWT-токенов |
| `ADMIN_USERNAME` | required | вход в админ-панель |
| `ADMIN_PASSWORD` | required | вход в админ-панель |
| `NODE_TOKEN` | **должен совпадать с воркером** | проверка handshake воркера в `workers.gateway.ts` |
| `PORT` | default `3000` | HTTP-порт |
| `API_PUBLIC_URL` | default `http://localhost:3000` | публичный URL (для воркеров и клиентов) |
| `JWT_EXPIRES_IN` | default `24h` | срок жизни JWT |

> 🔴 Если в проде `NODE_TOKEN=secret_node_token` (дефолт из `.env.example`) —
> поменяйте на нормальный секрет. Любой, кто его узнает, сможет
> представиться воркером. См. [RECOMMENDATIONS.md §1.1](RECOMMENDATIONS.md#11-дефолтный-секрет-воркера--critical).
> Тот же `NODE_TOKEN` должен быть и в `worker/.env`.

---

## 2. Worker — основное (`worker/.env`)

### 2.1. Применить diff диаризации (обязательно для эффекта)

См. TL;DR выше. Без этих 5 строк новый код-дефолты в `config.py` НЕ применятся,
потому что [`load_dotenv(override=True)`](../worker/config/config.py#L27) даёт
приоритет значениям из `.env`.

### 2.2. Проверить, что остальные ключи на месте

В `.env.example` обновились комментарии (рекомендованные значения для телефонии).
Полезно сверить с вашим живым `.env` следующие ключи (значения у вас уже
должны быть, просто сверьтесь):

```bash
PREPROCESSING_PROFILE=telephony   # 8 кГц mono звонки
ROLE_LABELING_MODE=callcenter      # роли менеджер/клиент
MODEL_TYPE=v3_e2e_rnnt             # ASR-модель (RNNT, протестировано)
DIARIZATION_MER_COS=0.98           # cluster merge cosine
DIARIZATION_ACCURATE=true
DIARIZATION_RESAMPLE=true          # librosa soxr_hq
DIARIZATION_NORMALIZE_PEAK=true
DIARIZATION_PROBE_ENABLED=false
DIARIZATION_PROFILE=accuracy_cpu

DIARIZATION_TELEPHONY_MIN_TURN_SEC=0.30
DIARIZATION_TELEPHONY_SECONDARY_RATIO=0.10
DIARIZATION_TELEPHONY_SECONDARY_MIN_SEC=0.8

NODE_TOKEN=<тот же что у Master>
MASTER_WS_URL=<URL Master API>
NODE_ID=<уникальный для каждого воркера, иначе они затирают друг друга в БД>
```

### 2.3. Новых обязательных переменных нет

Все добавленные дефолты в `config.py` (`telephony_like` авто-детект) работают
без env-флагов. Если вдруг видите регрессию — можете явно отключить:
```bash
# Отключает авто-детект телефонии в split-логике (откат к старому поведению)
# Обычно не нужно.
DIARIZATION_AUTODETECT_TELEPHONY=false
```
(этой переменной в коде пока нет — флаг для будущего отключения, если понадобится).

---

## 3. Worker — Docker Compose (GPU)

[`docker-compose.worker.gpu.yml`](../docker-compose.worker.gpu.yml) сейчас
**хардкодит** диаризацию через `environment:`:

```yaml
- DIARIZATION_BACKEND=auto
- DIARIZATION_PROFILE=accuracy_cpu
```

`auto` в этом списке = регрессия. Поменять на:

```diff
-       - DIARIZATION_BACKEND=auto
+       - DIARIZATION_BACKEND=senko
        - DIARIZATION_PROFILE=accuracy_cpu
+       - DIARIZATION_REFINE_THRESHOLD_SEC=1.5
+       - DIARIZATION_REFINE_WINDOW_SEC=0.5
+       - DIARIZATION_REFINE_SHIFT_SEC=0.2
+       - DIARIZATION_REFINE_MIN_SUBSEG_SEC=0.3
        - PYANNOTE_AUDIO_DEVICE=cuda
```

> Эти `environment:` значения **перекрывают** `worker/.env` при запуске через
> compose. Поэтому правка `worker/.env` без правки `docker-compose.worker.gpu.yml`
> на GPU-воркерах не подействует.

[`docker-compose.worker.yml`](../docker-compose.worker.yml) (CPU) хардкодит
только `PYTHONUNBUFFERED=1` — диаризацию берёт из `worker/.env`. Этот файл
**править не нужно** (если только не планируете включать voiceprint, см. §3.5).

### 3.5. Volume для voiceprints (только если планируете включать VOICEPRINT_ENABLED)

Фича voiceprint enrollment (см. [VOICEPRINT.md](VOICEPRINT.md)) хранит данные
в `/app/voiceprints/` ВНУТРИ контейнера. Без volume mount эти данные исчезнут
при `docker compose down` / пересборке образа. Если хотите включать voiceprint
в проде — в **обоих** compose-файлах:

```diff
 services:
   worker:
     volumes:
       - ./worker/models:/app/models
       - ./worker/models/hf:/root/.cache/huggingface
+      - ./worker/voiceprints:/app/voiceprints
```

Если voiceprint НЕ используется (`VOICEPRINT_ENABLED=false` или не указано)
— этот volume не нужен.

---

## 4. Порядок применения

### Подход A (rolling, без даунтайма)

1. Бэкап текущего `worker/.env` и `docker-compose.worker.gpu.yml`:
   ```bash
   cp worker/.env worker/.env.bak.$(date +%F)
   ```
2. На одной CPU-воркер-ноде применить worker/.env diff из §2.1, перезапустить контейнер.
3. Подождать 10-15 минут, через мониторинг проверить:
   - `transcription_tasks` в БД: новые задачи получает воркер с обновлённым `.env`.
   - В логах воркера должно быть `Senko Diarizer: mer_cos=0.980` и
     `Refinement: ... split, ... new speaker boundaries detected`.
   - Если есть Prometheus/log-aggregation — следить за counter ошибок.
4. Раскатить на остальные CPU-воркеры.
5. Аналогично для GPU-воркеров: правка `docker-compose.worker.gpu.yml` (§3) + перезапуск по одному.
6. Backend перезапускать не требуется (нет изменений).

### Подход B (короткий полный простой)

1. Остановить все воркеры (Master продолжит принимать задачи, они уйдут в `PENDING`).
2. Применить `.env` diff на всех воркерах + поправить `docker-compose.worker.gpu.yml`.
3. Запустить воркеры.
4. Master автоматически раздаст `PENDING` задачи воркерам (через offer/accept).

Lease-механизм у Master (~30с TTL) выдержит небольшой простой воркеров без
потери задач.

---

## 5. Проверка после деплоя

### 5.1. Smoke-тест по логам воркера

В логах нового запуска воркера должно появиться (после первой задачи):
```
[Diarization] Senko Diarizer: mer_cos=0.980 (reduce over-merging)
[Diarization] Senko patched: vad_threshold=0.45, min_silence=50ms, ...
[Diarization] Senko diarize: raw_speakers_detected=2, merged_speakers_detected=2, ...
[Diarization] Refinement: <N> long segments split, <M> new speaker boundaries detected
```

Если видите `Auto: backend=wespeaker score=0.97` (auto-роутер выбрал wespeaker) —
значит `.env` не применился или compose-override сильнее (см. §3).

### 5.2. Регрессионный gate (только если есть копия 6 ref-звонков на проде)

В контейнере:
```bash
docker compose -f docker-compose.worker.yml exec worker python scripts/evaluate_diarization_quality.py \
  --golden test_data/diarization_golden.json --download
```
Ожидаемое: `Средний best-score: 1.000` (мягкий gate, все 6 — `OK`).

Строгий gate:
```bash
docker compose -f docker-compose.worker.yml exec worker python scripts/evaluate_diarization_quality.py \
  --golden test_data/reports/fid/ --download
```
Ожидаемое: средний FID ~0.889 (Флора — единственный «жёлтый», см.
[DIARIZATION.md](DIARIZATION.md)).

> Для локального dev те же команды без `docker compose ... exec worker`,
> просто `cd worker && .venv/bin/python scripts/...` если есть `.venv`
> для разработки (в проде .venv не используется — все deps стоят
> системно через `pip install` в Dockerfile).

### 5.3. Sanity-метрики на боевом потоке

Через 1-2 часа после раскатки сравнить с дозираскатками:
- Среднее `speaker_changes` на минуту разговора (`extendedResult.diarization.speaker_changes / duration_seconds * 60`).
  Ожидается рост на 10-20% (мы стали лучше ловить короткие реплики).
- Доля задач с `warnings: ["single_speaker_only"]` → должна остаться той же или упасть.
- Доля задач с `warnings: ["text_loss_detected"]` → не должна расти.
- Среднее `rtf` (real-time factor) на воркере → не должно ухудшиться более чем на 10-15%.

---

## 6. Откат (rollback)

Полный откат **за минуту**: положить обратно бэкап `worker/.env` и перезапустить.

```bash
cp worker/.env.bak.YYYY-MM-DD worker/.env
docker compose -f docker-compose.worker.yml restart worker
# (или ваш orchestrator)
```

Никаких миграций БД делать **не нужно** — схема не менялась.

Версия кода: если код тоже хочется откатить, на каждом воркере:
```bash
git checkout 26c30fc          # последний коммит до новых изменений
docker compose -f docker-compose.worker.yml up -d --build worker
```

Master при откате воркеров продолжит работать.

---

## 7. Что НЕ нужно делать

- ❌ Не нужно обновлять Postgres / запускать миграции — `prisma/schema.prisma` не менялась.
- ❌ Не нужно перебирать `node_modules` / `npm install` в backend — `package.json` не менялся.
- ❌ Не нужно перекачивать ML-модели — `worker/models/` не менялся.
- ❌ Не нужно ставить `pyannote.audio v4` в воркер — она в `requirements-pyannote.txt`
  (опциональная), её не используем (см. [DIARIZATION.md](DIARIZATION.md), §«Что не делать»).

---

## 8. Источники по теме

- [DIARIZATION.md](DIARIZATION.md) — почему именно эти значения, что отвергнуто.
- [RECOMMENDATIONS.md](RECOMMENDATIONS.md) — `NODE_TOKEN` fail-fast (§1.1),
  пин git-deps (§2.1), backend-тесты на шедулер (§5.1).
- [worker/.env.example](../worker/.env.example) — полный шаблон с
  обновлёнными комментариями и рекомендованными значениями.
