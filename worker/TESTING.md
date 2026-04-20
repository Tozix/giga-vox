# Тестирование диаризации

## Установка

```bash
cd /home/tozix/dev/giga-vox/worker

# Установить зависимости
pip install -r requirements.txt
```

## Запуск теста

```bash
python scripts/run_transcription_test.py test_audio/2.mp3 --summary
```

## Все настройки через .env

```env
# === DIARIZATION ===
DIARIZATION_DEVICE=auto
DIARIZATION_MAX_SPEAKERS=6
DIARIZATION_MER_COS=0.98
DIARIZATION_ACCURATE=true
DIARIZATION_RESAMPLE=true
DIARIZATION_STEREO_SPLIT=true
DIARIZATION_NORMALIZE_PEAK=true
```

## Пример вывода

```
=== test_audio/2.mp3 ===
  model=v3_e2e_ctc, punct=basic
  diarization=True, backend=senko, mode=fixed_2

=== TIMING ===
  wall_time:  89.3s
  audio:      168.2s
  RTF:        0.531
  asr_time:   82.1s
  diar_time:  ~7.2s
  segments:   47

=== DIARIZATION ===
  pipeline:         diarization_first
  diar_segs:        47
  assigned_segs:    52

=== SPEAKERS (2) ===
  SPEAKER 1: 28 turns, 4m 32.1s
  SPEAKER 2: 24 turns, 3m 18.4s
  speaker_changes: 51

✓ 2 speakers detected
```

## Troubleshooting

**⚠️ Один спикер вместо двух**
→ увеличь `DIARIZATION_MER_COS` в `.env`

## Docker

```bash
# Собрать
docker build -t giga-vox-worker .

# Запустить
docker run -e LOG_LEVEL=INFO giga-vox-worker
```