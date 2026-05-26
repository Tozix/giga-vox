# Per-call golden reports

Каждый звонок (компания × запись) описывается **одним JSON-файлом** в одной из директорий:

| Директория | Назначение | Порог в quality-gate |
|---|---|---|
| `fid/` | Строгий ASR-fidelity gate: пропуски (`contains`), галлюцинации (`absent`), тонкие границы спикеров (`different_speaker`). Изначально часть проверок может быть КРАСНОЙ — это и есть «куда расти». | по выбору |
| `diar/` | (можно положить per-call файлы и для мягкого фразового gate, аналогично `fid/`) | 0.95 |

## Как добавить новую компанию/звонок

**В проде (Docker):**
```bash
docker compose -f docker-compose.worker.yml exec worker python scripts/add_call.py \
  --gate fid \
  --company "ИмяКомпании" \
  --record-id <uuid> \
  --audio-url https://example.com/path/to/call.mp3 \
  --contains "фраза которая должна быть" \
  --absent "галлюцинация которой быть НЕ должно" \
  --different "оператор сказал X|клиент ответил Y" \
  --same "одна реплика часть 1|одна реплика часть 2"
```

**Локально (dev, если есть `worker/.venv`):**
```bash
cd worker
.venv/bin/python scripts/add_call.py --gate fid --company ... # остальные параметры аналогично
```

Файл попадёт в `worker/test_data/reports/fid/<slug>-<short>.json`. Никаких правок кода или монолитного JSON — он автоматически подхватывается:

```bash
# в проде
docker compose -f docker-compose.worker.yml exec worker python scripts/evaluate_diarization_quality.py \
  --golden test_data/reports/fid/ \
  --records <uuid> --download
```

## Схема per-call файла

Тот же набор полей, что и записи в старом монолитном golden:

```json
{
  "company": "...",
  "record_id": "<uuid>",
  "filename": "<slug>-<short>.mp3",
  "audio_url": "https://...",
  "expected_speakers": 2,
  "min_speaker_changes": 18,        // опционально
  "max_speaker_changes": 42,        // опционально
  "expectations": [
    { "type": "contains",          "phrase": "..." },
    { "type": "absent",            "phrase": "...", "threshold": 0.85 },
    { "type": "same_speaker",      "phrases": ["...", "..."], "min_found": 2 },
    { "type": "different_speaker", "phrases": ["...", "..."], "min_found": 2 },
    { "type": "monologue",         "phrases": ["...", "..."], "min_found": 3, "min_same_ratio": 0.75 },
    { "type": "role_sequence",
      "items": [
        {"role": "operator", "phrase": "..."},
        {"role": "client",   "phrase": "..."}
      ],
      "min_ok": 2
    }
  ]
}
```

## Опциональный `meta.json`

Может задать `version` и `description` для всего набора (используется в выводе).

## Зачем так

Один монолитный JSON ломался бы при merge между ветками/командами, плохо
масштабируется на десятки/сотни компаний, и располагает разработчиков
встраивать **per-company лексические эвристики прямо в код** — а это оверфит.
Per-call файлы превращают регрессионный набор в данные, которыми может
управлять любой пользователь без правки пайплайна.
