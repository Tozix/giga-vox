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
python scripts/run_transcription_test.py test_audio/2.mp3 --diarization --num-speakers 2
python scripts/run_transcription_test.py test_audio/2.mp3 --no-diarization
```

## Stage timing

Каждый прогон выводит разбивку по стадиям:

```
=== STAGE TIMING ===
  download               :   0.12s (  1.5%)
  prepare_wav            :   0.08s (  1.0%)
  diarization            :   7.23s ( 87.3%)
  load_audio_for_asr     :   0.11s (  1.3%)
  asr                    :  82.10s
  result_build           :   0.001s ( 0.0%)
  TOTAL                  :  89.54s
```

## Параллельный benchmark

```bash
# Параллельный прогон 4 одинаковых задач
python scripts/run_transcription_test.py test_audio/2.mp3 --parallel 4

# Сравнение sequential vs parallel
python scripts/run_transcription_test.py test_audio/2.mp3 --compare --parallel 4
```

Вывод `--compare` показывает speedup и throughput gain.

## Все настройки через .env

```env
# === Concurrency (split by level) ===
# MAX_CONCURRENT_JOBS: max simultaneous tasks in the worker
# ASR_SEGMENT_PARALLELISM: parallel ASR chunks inside one task (-1 = auto)
# DIARIZATION_MAX_PARALLEL: concurrent diarize() calls (1 = sequential on CPU)
# CPU_ADMISSION_MIN_ACTIVE_JOBS: CPU-gate включается только с N активных задач
MAX_CONCURRENT_JOBS=4
CONCURRENT_TASKS=0
ASR_SEGMENT_PARALLELISM=1
DIARIZATION_MAX_PARALLEL=2
CPU_TARGET_UTILIZATION=0.95
CPU_ADMISSION_ENABLED=true
CPU_ADMISSION_MIN_ACTIVE_JOBS=2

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

=== STAGE TIMING ===
  download               :   0.12s (  1.5%)
  prepare_wav            :   0.08s (  1.0%)
  diarization            :   7.23s ( 87.3%)
  load_audio_for_asr     :   0.11s (  1.3%)
  asr                    :  82.10s
  TOTAL                  :  89.54s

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
