# Диаризация и пословная точность ASR — итог расследования

> Branch `ref24`. Коммиты `f5f16b6`, `e03ca19`. Измерено на 6 эталонных
> mono 8 кГц телефонных звонках (Гордо ×2, Альфа, Warmmet, Флора, БФЛ).

## TL;DR

| Конфиг | FID strict | Δ vs baseline |
|---|---|---|
| baseline (`.env: BACKEND=auto`) | 0.800 | — |
| force-senko direct | 0.856 | +0.056 |
| **+ finer refine knobs (текущее код-default)** | **0.889** | **+0.089** |

Текущий **универсальный** потолок для mono 8 кГц = **FID 0.889**. Остаток —
~0.7-1 секундные интерлюции клиента внутри длинных сегментов оператора, где ни
один из трёх испробованных диаризаторов (senko/wespeaker/pyannote community-1)
не ставит границу. Это акустический предел короткой реплики на 8 кГц mono.

## Рекомендованный live-`.env` diff

Код-дефолты в [worker/config/config.py](../worker/config/config.py) уже
оптимальны. `worker/.env` перетирает их через `load_dotenv(override=True)`,
поэтому для применения нужно отредактировать **именно живой `.env`**:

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

После применения: FID на 6 ref-звонках = 0.889, БФЛ-склейка
«первоначальный взнос → Я понял» исчезает, Гордо-d7 «Как у вас… → Я не могу»
тоже разделяется, остальные 4 звонка без регрессий.

## Универсальные принципы (что НЕ делать)

1. **Не добавлять лексические правила под конкретные фразы** в
   [speaker_role_labeler.py](../worker/services/speaker_role_labeler.py) или
   [speaker_diarization.py](../worker/services/speaker_diarization.py). Это
   оверфит под текущие 6 компаний; на новых не будет работать.
2. **Не выкручивать refinement тоньше** `WINDOW=0.5`: проверено,
   `WINDOW=0.4` даёт ping-pong над-сегментацию (FID 0.889→0.800,
   d7/6183/Альфа регрессируют).
3. **Не включать diarization-first** для общего случая (`ASR_FIRST_FOR_TELEPHONY=false`):
   фрагментирует ASR на короткие чанки, GigaAM теряет качество (FID 0.800→0.767).
4. **Не включать pyannote community-1** для mono 8 кГц без отдельных замеров:
   на narrowband audio схлопывается в 1 спикера (FID→0.0 на Флоре).
5. **Не делать diarization-aware ASR chunking** в текущем виде (force-split
   ASR-чанков по диаризации): senko после refinement даёт много границ,
   force-split → over-fragmentation → FID 0.889→0.633.

## Как добавить новую компанию/звонок в регрессионный набор

Никакой правки кода. Один JSON в [worker/test_data/reports/fid/](../worker/test_data/reports/fid/),
автоматически подхватывается eval-скриптом.

**В проде (контейнер):**
```bash
docker compose -f docker-compose.worker.yml exec worker python scripts/add_call.py \
  --gate fid --company "ИмяКомпании" --record-id <uuid> \
  --audio-url https://example.com/call.mp3 \
  --contains "фраза которая должна быть" \
  --absent "галлюцинация которой быть не должно" \
  --different "оператор сказал X|клиент ответил Y" \
  --same "одна реплика часть 1|одна реплика часть 2"
```

**Локальная разработка (если есть `worker/.venv`):**
```bash
cd worker
.venv/bin/python scripts/add_call.py --gate fid --company ... # остальное так же
```

Детали схемы — в [worker/test_data/reports/README.md](../worker/test_data/reports/README.md).

## Прогон регрессии

В проде:
```bash
docker compose -f docker-compose.worker.yml exec worker python scripts/evaluate_diarization_quality.py \
  --golden test_data/reports/fid/ --download
```

Или официальный gate (мягкий, фразовый, порог 0.95):

```bash
docker compose -f docker-compose.worker.yml exec worker bash scripts/diarization_quality_gate.sh
```

Локально (dev) — те же команды без `docker compose ... exec worker`, через `.venv/bin/python`.

## Что было сделано в коде (универсально)

- [f5f16b6](https://github.com/Tozix/giga-vox/commit/f5f16b6):
  - `config.py`: дефолты refinement-кнопок выровнены к измеренному оптимуму.
  - `.env.example` / `example.env`: рекомендованные значения с обоснованием в комментариях.
  - `evaluate_diarization_quality.py`: новый тип проверки `absent` для guard'а от ASR-галлюцинаций.
  - `asr_fidelity_golden.json`: первоначальный строгий gate (позже мигрирован в `reports/fid/`).
- [e03ca19](https://github.com/Tozix/giga-vox/commit/e03ca19):
  - `speaker_diarization.py`: split-логика теперь сама понимает 8 кГц/narrowband
    (через `_effective_telephony`, set в `diarize()` из `audio_profile.telephony_like`),
    не зависит от литерального `PREPROCESSING_PROFILE`. Защищает от silent-merges,
    когда юзер забыл выставить `PREPROCESSING_PROFILE=telephony`.
  - `load_golden()` теперь принимает директорию.
  - `worker/test_data/reports/fid/*.json` — по одному файлу на запись.
  - `worker/scripts/add_call.py` — CLI для добавления новой компании/звонка.
  - `worker/test_data/reports/README.md` — формат + примеры.

## Когда стоит вернуться

- Появится возможность работы с **широкополосным звуком** (16 кГц+, не телефония) —
  pyannote community-1 будет работать корректно, акустический потолок диаризации поднимется.
- Появятся **многоканальные записи** — `DIARIZATION_STEREO_SPLIT=true` даст 100% разделение.
- Появится бюджет на **enrollment операторов** (см. [RECOMMENDATIONS.md](RECOMMENDATIONS.md) →
  Продуктовые фичи) — даст качественный скачок без оверфита.
- Появится более 6 ref-звонков в `reports/fid/` — текущие выводы можно будет
  проверить на устойчивость.

## Память сессии

См. [memory файл расследования](../../.claude/projects/-home-tozix-dev-giga-vox/memory/giga-vox-diarization-investigation.md)
(подробности по каждому отвергнутому эксперименту, root causes, gotcha с `load_dotenv(override=True)`).
