import math
import os
from pathlib import Path
from typing import List

from dotenv import load_dotenv
from logger import NestLogger

# Определяем путь к корню проекта (где находится .env файл)
BASE_DIR = Path(__file__).resolve().parent.parent

# Определяем режим работы: Docker или локальная разработка
# В Docker переменные окружения должны быть установлены через ENV
# В локальном режиме загружаем из .env файла
IS_DOCKER = os.getenv("DOCKER_ENV", "false").lower() == "true" or os.path.exists(
    "/.dockerenv"
)
IS_LOCAL = not IS_DOCKER

# Создание логгера
logger = NestLogger(name="Config", level="INFO", context="Config")

# Загрузка переменных из .env только в локальном режиме
env_loaded = False
if IS_LOCAL:
    env_path = BASE_DIR / ".env"
    env_loaded = load_dotenv(dotenv_path=env_path, override=True)
    if env_loaded:
        logger.info(f"Локальный режим: переменные окружения загружены из: {env_path}")
    else:
        logger.warn(
            f"Локальный режим: файл .env не найден по пути: {env_path}. Используются значения по умолчанию."
        )
else:
    logger.info(
        "Docker режим: переменные окружения загружаются из окружения контейнера"
    )


class Config:
    BASE_DIR = BASE_DIR

    @staticmethod
    def str_to_bool(value):
        if isinstance(value, str):
            return value.lower() in ("true", "1", "t")
        return False

    @staticmethod
    def parse_preload_models() -> List[str]:
        """Список моделей для предзагрузки при старте воркера. Пусто = только ленивая загрузка."""
        val = os.getenv("PRELOAD_MODELS", "").strip()
        if not val:
            return []
        return [m.strip() for m in val.split(",") if m.strip()]

    @staticmethod
    def detect_available_cpu_count() -> int:
        """Возвращает доступное число CPU с учетом affinity/cgroup-лимита ноды."""
        explicit_limit = int(getattr(Config, "NODE_CPU_LIMIT_CORES", 0) or 0)
        if explicit_limit > 0:
            return explicit_limit

        if hasattr(os, "sched_getaffinity"):
            try:
                affinity = os.sched_getaffinity(0)
                if affinity:
                    return len(affinity)
            except Exception:
                pass

        return os.cpu_count() or 4

    # GigaAM (https://github.com/salute-developers/GigaAM)
    # ASR-модели v4 (dual-head: одновременно выдают e2e и raw головы)
    ASR_V4_MODELS = ("v4_rnnt", "v4_ctc", "multilingual_v2_rnnt")
    # Legacy ASR-модели (v2/v3, обратная совместимость)
    ASR_LEGACY_MODELS = (
        "v3_e2e_rnnt",
        "v3_e2e_ctc",
        "v3_rnnt",
        "v3_ctc",
        "v2_rnnt",
        "v2_ctc",
    )
    # Все ASR-модели, доступные для выбора в запросе
    ASR_MODELS = ASR_V4_MODELS + ASR_LEGACY_MODELS
    # Модели с dual-head выходом (heads={"e2e": ..., "raw": ...})
    DUAL_HEAD_MODELS = ASR_V4_MODELS
    # Дефолтная модель, если клиент не передал model
    MODEL_TYPE = os.getenv("MODEL_TYPE", "v4_rnnt")
    MODEL_PATH = os.getenv("MODEL_PATH", "./models")
    MIN_SILENCE_LEN = os.getenv("MIN_SILENCE_LEN", 1000)
    SILENCE_THRESH = os.getenv("SILENCE_THRESH", -40)
    # Длина сегмента в миллисекундах (0 = без лимита)
    MAX_SEGMENT_LEN = int(os.getenv("MAX_SEGMENT_LEN", "60000"))
    USE_SEGMENT_DELIMITERS = str_to_bool(os.getenv("USE_SEGMENT_DELIMITERS", "False"))
    USE_FP16 = str_to_bool(os.getenv("USE_FP16", "False"))
    CONCURRENT_TASKS = int(os.getenv("CONCURRENT_TASKS", "0"))
    MAX_CONCURRENT_JOBS = int(
        os.getenv("MAX_CONCURRENT_JOBS", "").strip()
        or (str(CONCURRENT_TASKS) if CONCURRENT_TASKS > 0 else "0")
    )
    _asr_seg_par = os.getenv("ASR_SEGMENT_PARALLELISM", "").strip()
    ASR_SEGMENT_PARALLELISM = int(_asr_seg_par) if _asr_seg_par else -1
    DIARIZATION_MAX_PARALLEL = int(os.getenv("DIARIZATION_MAX_PARALLEL", "0"))
    USE_VAD_ONNX = str_to_bool(os.getenv("USE_VAD_ONNX", "True"))
    ASR_SEGMENTATION_AUTO_TUNE = str_to_bool(
        os.getenv("ASR_SEGMENTATION_AUTO_TUNE", "True")
    )
    VAD_MERGE_GAP_MS = int(os.getenv("VAD_MERGE_GAP_MS", "500"))
    # TORCH_NUM_THREADS: 0 = auto-budget. При MAX_CONCURRENT_JOBS>1 значение
    # трактуется как целевой CPU-budget на одну задачу, а общий process-wide
    # torch thread pool вычисляется автоматически.
    TORCH_NUM_THREADS = int(os.getenv("TORCH_NUM_THREADS", "0"))
    _interop = os.getenv("TORCH_NUM_INTEROP_THREADS", "").strip()
    TORCH_NUM_INTEROP_THREADS = int(_interop) if _interop.isdigit() else None
    CPU_TARGET_UTILIZATION = float(os.getenv("CPU_TARGET_UTILIZATION", "0.9"))
    CPU_ADMISSION_ENABLED = str_to_bool(os.getenv("CPU_ADMISSION_ENABLED", "true"))
    CPU_ADMISSION_MIN_ACTIVE_JOBS = int(os.getenv("CPU_ADMISSION_MIN_ACTIVE_JOBS", "1"))
    USE_PUNCTUATION_RESTORATION = str_to_bool(
        os.getenv("USE_PUNCTUATION_RESTORATION", "True")
    )
    USE_ML_PUNCTUATION = str_to_bool(os.getenv("USE_ML_PUNCTUATION", "False"))
    ASR_LEXICON_NORMALIZATION_ENABLED = str_to_bool(
        os.getenv("ASR_LEXICON_NORMALIZATION_ENABLED", "True")
    )
    LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO")

    # Speaker diarization (senko)
    DIARIZATION_DEVICE = os.getenv("DIARIZATION_DEVICE", "auto")  # auto|cpu|cuda
    DIARIZATION_MAX_SPEAKERS = int(os.getenv("DIARIZATION_MAX_SPEAKERS", "6"))
    # mer_cos: порог слияния кластеров. По умолчанию 0.9 — меньше слияния, лучше разделение 2 спикеров (при 0.875 один кластер).
    _mer_cos = os.getenv("DIARIZATION_MER_COS", "").strip()
    if _mer_cos and _mer_cos.replace(".", "", 1).isdigit():
        DIARIZATION_MER_COS = float(_mer_cos)
    else:
        DIARIZATION_MER_COS = 0.9
    # Точный режим: короче подсегменты в senko — лучше разделение похожих голосов, чуть дольше по времени.
    DIARIZATION_ACCURATE = str_to_bool(os.getenv("DIARIZATION_ACCURATE", "false"))
    # Ресэмплинг в 16 kHz: librosa (soxr_hq) — качественнее, pydub — быстрее. При похожих голосах попробовать librosa.
    DIARIZATION_RESAMPLE = (
        os.getenv("DIARIZATION_RESAMPLE", "pydub").strip().lower() or "pydub"
    ) in ("librosa", "1", "true")
    # Пиковая нормализация перед диаризацией (может помочь при тихом/неравномерном звуке).
    DIARIZATION_NORMALIZE_PEAK = str_to_bool(
        os.getenv("DIARIZATION_NORMALIZE_PEAK", "false")
    )
    # Стерео: левый канал = спикер 1, правый = спикер 2 (для записей звонков с разделением по каналам).
    DIARIZATION_STEREO_SPLIT = str_to_bool(
        os.getenv("DIARIZATION_STEREO_SPLIT", "false")
    )
    # VAD порог чувствительности (ниже = больше речи обнаруживается, лучше для тихих спикеров).
    DIARIZATION_VAD_THRESHOLD = float(os.getenv("DIARIZATION_VAD_THRESHOLD", "0.52"))
    # VAD минимальная пауза между речевыми сегментами (мс). Меньше = больше разбиений.
    DIARIZATION_VAD_MIN_SILENCE_MS = int(
        os.getenv("DIARIZATION_VAD_MIN_SILENCE_MS", "120")
    )
    # VAD минимальная длительность речевого сегмента (мс). Меньше = короче реплики.
    DIARIZATION_VAD_MIN_SPEECH_MS = int(
        os.getenv("DIARIZATION_VAD_MIN_SPEECH_MS", "250")
    )
    # Senko: максимальный gap (сек) для слияния сегментов одного спикера. Меньше = больше сегментов.
    DIARIZATION_MERGE_GAP_SEC = float(os.getenv("DIARIZATION_MERGE_GAP_SEC", "0.7"))
    # Senko: минимальная длительность сегмента (сек). Короче — удаляются. Меньше = сохраняем короткие реплики.
    DIARIZATION_MIN_SEGMENT_SEC = float(os.getenv("DIARIZATION_MIN_SEGMENT_SEC", "0.4"))
    # Worker: gap для слияния одного спикера в normalize_segments_for_transcript (мс).
    DIARIZATION_WORKER_MERGE_GAP_MS = int(
        os.getenv("DIARIZATION_WORKER_MERGE_GAP_MS", "400")
    )
    # Worker: минимальная длительность реплики в normalize_segments_for_transcript (мс).
    DIARIZATION_WORKER_MIN_TURN_MS = int(
        os.getenv("DIARIZATION_WORKER_MIN_TURN_MS", "250")
    )
    # Assignment: минимальная длительность turn-а (сек) при split ASR по speaker boundaries.
    DIARIZATION_ASSIGN_MIN_TURN_SEC = float(
        os.getenv("DIARIZATION_ASSIGN_MIN_TURN_SEC", "0.45")
    )
    # Telephony: минимальная длительность turn-а (сек) для телефонии (ослаблено для backchannel).
    DIARIZATION_TELEPHONY_MIN_TURN_SEC = float(
        os.getenv("DIARIZATION_TELEPHONY_MIN_TURN_SEC", "0.20")
    )
    # Telephony: минимальный secondary ratio для multi-speaker split (ниже = больше split).
    DIARIZATION_TELEPHONY_SECONDARY_RATIO = float(
        os.getenv("DIARIZATION_TELEPHONY_SECONDARY_RATIO", "0.10")
    )
    # Telephony: минимальная secondary duration для multi-speaker split (сек).
    DIARIZATION_TELEPHONY_SECONDARY_MIN_SEC = float(
        os.getenv("DIARIZATION_TELEPHONY_SECONDARY_MIN_SEC", "0.35")
    )
    # Assignment: разрешать split по коротким диалоговым ответам внутри длинного ASR-сегмента.
    DIARIZATION_SHORT_REPLY_SPLIT_ENABLED = str_to_bool(
        os.getenv("DIARIZATION_SHORT_REPLY_SPLIT_ENABLED", "True")
    )
    DIARIZATION_SHORT_REPLY_MAX_WORDS = int(
        os.getenv("DIARIZATION_SHORT_REPLY_MAX_WORDS", "5")
    )
    DIARIZATION_LOW_SECONDARY_MIN_SEC = float(
        os.getenv("DIARIZATION_LOW_SECONDARY_MIN_SEC", "0.18")
    )
    # ASR-first лучше сохраняет короткие ответы в телефонных диалогах.
    ASR_FIRST_FOR_TELEPHONY = str_to_bool(
        os.getenv("ASR_FIRST_FOR_TELEPHONY", "True")
    )
    # ASR: минимальная длина сегмента для VAD в режиме телефонии (мс).
    ASR_TELEPHONY_MIN_SEGMENT_MS = int(os.getenv("ASR_TELEPHONY_MIN_SEGMENT_MS", "300"))
    # ASR: минимальная тишина для split VAD в режиме телефонии (мс).
    ASR_TELEPHONY_MIN_SILENCE_MS = int(os.getenv("ASR_TELEPHONY_MIN_SILENCE_MS", "350"))
    # ASR: merge gap для склейки соседних VAD-чанков в режиме телефонии (мс).
    ASR_TELEPHONY_MERGE_GAP_MS = int(os.getenv("ASR_TELEPHONY_MERGE_GAP_MS", "200"))
    # ASR: ограничение длины чанка в режиме телефонии (мс).
    ASR_TELEPHONY_MAX_SEGMENT_MS = int(
        os.getenv("ASR_TELEPHONY_MAX_SEGMENT_MS", "7000")
    )
    # ASR: overlap между соседними чанками в общем режиме (мс).
    ASR_CHUNK_OVERLAP_MS = int(os.getenv("ASR_CHUNK_OVERLAP_MS", "0"))
    # ASR: overlap между соседними чанками в режиме телефонии (мс).
    ASR_TELEPHONY_CHUNK_OVERLAP_MS = int(
        os.getenv("ASR_TELEPHONY_CHUNK_OVERLAP_MS", "250")
    )
    # Refinement: уточнение границ спикеров через sliding window embeddings.
    DIARIZATION_REFINE_ENABLED = str_to_bool(
        os.getenv("DIARIZATION_REFINE_ENABLED", "true")
    )
    SENKO_WARMUP = str_to_bool(os.getenv("SENKO_WARMUP", "False"))
    # Refinement: минимальная длина сегмента (сек) для запуска refinement.
    # 1.5 — финер дефолт для телефонии: ловит короткие интерлюции (~1с клиента
    # внутри длинного сегмента оператора). Значение 2.5 было слишком грубым
    # и пропускало склейки question→short-answer. Измерено на 6 ref-звонках:
    # 1.5 → FID 0.889 vs 2.5 → 0.856 (force-senko base).
    DIARIZATION_REFINE_THRESHOLD_SEC = float(
        os.getenv("DIARIZATION_REFINE_THRESHOLD_SEC", "1.5")
    )
    # Refinement: размер sliding window (сек) для извлечения эмбеддингов.
    # 0.5 — оптимум для 8 кГц телефонии (0.75 пропускает короткие реплики,
    # 0.4 даёт ping-pong над-сегментацию).
    DIARIZATION_REFINE_WINDOW_SEC = float(
        os.getenv("DIARIZATION_REFINE_WINDOW_SEC", "0.5")
    )
    # Refinement: шаг sliding window (сек).
    DIARIZATION_REFINE_SHIFT_SEC = float(
        os.getenv("DIARIZATION_REFINE_SHIFT_SEC", "0.2")
    )
    # Refinement: минимальная длина подсегмента после refinement (сек).
    # 0.3 — позволяет выделять backchannel'ы и короткие ответы ~0.4с.
    DIARIZATION_REFINE_MIN_SUBSEG_SEC = float(
        os.getenv("DIARIZATION_REFINE_MIN_SUBSEG_SEC", "0.3")
    )

    # Выбор backend диаризации: senko | wespeaker | pyannote_rs | pyannote_audio | auto
    DIARIZATION_BACKEND = os.getenv("DIARIZATION_BACKEND", "senko").strip().lower()

    # Профиль диаризации: accuracy_cpu | balanced_cpu | fast_cpu | auto
    # Определяет порядок и стратегию выбора backend-а.
    # auto — legacy-поведение (роутинг по arch/cuda как раньше).
    DIARIZATION_PROFILE = os.getenv("DIARIZATION_PROFILE", "auto").strip().lower()

    # Preprocessing профиль: minimal | telephony | experimental_denoise
    # minimal — только ресэмплинг + mono + защита от клиппинга.
    # telephony — + highpass 300Hz (для narrowband/телефонии).
    # experimental_denoise — + denoise (только после замеров на своей выборке).
    PREPROCESSING_PROFILE = (
        os.getenv("PREPROCESSING_PROFILE", "minimal").strip().lower()
    )

    # Единый профиль VAD: auto|minimal|telephony|poor_quality
    VAD_PROFILE = os.getenv("VAD_PROFILE", "auto").strip().lower()
    VAD_ADAPTIVE_ENABLED = str_to_bool(os.getenv("VAD_ADAPTIVE_ENABLED", "True"))
    VAD_THRESHOLDS = os.getenv("VAD_THRESHOLDS", "0.50,0.40,0.30").strip()
    VAD_MIN_COVERAGE_RATIO = float(os.getenv("VAD_MIN_COVERAGE_RATIO", "0.03"))
    VAD_MAX_FRAGMENT_RATE = float(os.getenv("VAD_MAX_FRAGMENT_RATE", "140.0"))
    VAD_SPEECH_PAD_MS = int(os.getenv("VAD_SPEECH_PAD_MS", "120"))
    VAD_ENERGY_FALLBACK_ENABLED = str_to_bool(
        os.getenv("VAD_ENERGY_FALLBACK_ENABLED", "True")
    )
    TELEPHONY_AUTO_DETECT = str_to_bool(os.getenv("TELEPHONY_AUTO_DETECT", "True"))
    STEREO_SPLIT_AUTO_DETECT = str_to_bool(
        os.getenv("STEREO_SPLIT_AUTO_DETECT", "True")
    )
    TEXT_PRESERVATION_GUARD = str_to_bool(
        os.getenv("TEXT_PRESERVATION_GUARD", "True")
    )
    DIARIZATION_MICRO_TURN_POLICY = os.getenv(
        "DIARIZATION_MICRO_TURN_POLICY", "merge_artifacts"
    ).strip().lower()

    # Role labeling: none | generic | callcenter | medical
    # none — не назначать роли (только speaker_id).
    # generic — эвристический role labeling по статистике диалога.
    # callcenter — channel/metadata-first + классификатор оператор/клиент.
    # medical — классификатор врач/пациент.
    ROLE_LABELING_MODE = os.getenv("ROLE_LABELING_MODE", "none").strip().lower()
    # Минимальная уверенность для назначения роли (ниже → unknown)
    ROLE_LABELING_MIN_CONFIDENCE = float(
        os.getenv("ROLE_LABELING_MIN_CONFIDENCE", "0.6")
    )

    # Voiceprint enrollment операторов (см. docs/VOICEPRINT.md)
    # Если включено и для компании есть voiceprint'ы в VOICEPRINT_DIR/<company>.json
    # → роль operator/client определяется акустически (через wespeaker эмбеддинг),
    # а не лексическими правилами в speaker_role_labeler.py. Default off —
    # фича не работает, пока вы не зарегистрировали хотя бы один voiceprint
    # через worker/scripts/enroll_operator.py.
    VOICEPRINT_ENABLED = str_to_bool(os.getenv("VOICEPRINT_ENABLED", "False"))
    VOICEPRINT_DIR = os.getenv("VOICEPRINT_DIR", "").strip()
    VOICEPRINT_MATCH_THRESHOLD = float(
        os.getenv("VOICEPRINT_MATCH_THRESHOLD", "0.7") or "0.7"
    )
    VOICEPRINT_MIN_SPEAKER_DURATION_SEC = float(
        os.getenv("VOICEPRINT_MIN_SPEAKER_DURATION_SEC", "1.0") or "1.0"
    )
    VOICEPRINT_MAX_RANGES_PER_SPEAKER = int(
        os.getenv("VOICEPRINT_MAX_RANGES_PER_SPEAKER", "20") or "20"
    )

    # Canary rollout: процент задач (0-100), направляемых на experimental backend/profile.
    # 0 = выключено (все задачи идут на основной профиль).
    # Для A/B: установить DIARIZATION_CANARY_PCT=10, DIARIZATION_CANARY_PROFILE=accuracy_cpu
    DIARIZATION_CANARY_PCT = int(os.getenv("DIARIZATION_CANARY_PCT", "0"))
    DIARIZATION_CANARY_PROFILE = (
        os.getenv("DIARIZATION_CANARY_PROFILE", "").strip().lower()
    )
    # Quality gate: минимальный score для canary backend (ниже = автоматический откат на baseline)
    DIARIZATION_CANARY_MIN_SCORE = float(
        os.getenv("DIARIZATION_CANARY_MIN_SCORE", "0.65")
    )

    # Auto router (score-based)
    DIARIZATION_AUTO_SCORE_TARGET = float(
        os.getenv("DIARIZATION_AUTO_SCORE_TARGET", "0.78")
    )
    DIARIZATION_PROBE_ENABLED = str_to_bool(
        os.getenv("DIARIZATION_PROBE_ENABLED", "true")
    )
    DIARIZATION_PROBE_WINDOW_SEC = float(
        os.getenv("DIARIZATION_PROBE_WINDOW_SEC", "20")
    )
    DIARIZATION_PROBE_MAX_WINDOWS = int(os.getenv("DIARIZATION_PROBE_MAX_WINDOWS", "2"))
    DIARIZATION_PROBE_MIN_DURATION_SEC = float(
        os.getenv("DIARIZATION_PROBE_MIN_DURATION_SEC", "60")
    )
    DIARIZATION_PROBE_FAST_MARGIN = float(
        os.getenv("DIARIZATION_PROBE_FAST_MARGIN", "0.03")
    )
    DIARIZATION_AUTO_ORDER_CPU = os.getenv(
        "DIARIZATION_AUTO_ORDER_CPU", "senko,pyannote_rs,wespeaker"
    )
    DIARIZATION_AUTO_ORDER_GPU = os.getenv(
        "DIARIZATION_AUTO_ORDER_GPU", "senko,wespeaker,pyannote_rs"
    )
    DIARIZATION_AUTO_ORDER_ARM64 = os.getenv(
        "DIARIZATION_AUTO_ORDER_ARM64", "senko,wespeaker,pyannote_rs"
    )

    # pyannote-rs backend
    PYANNOTE_RS_BINARY = os.getenv("PYANNOTE_RS_BINARY", "pyannote-rs").strip()
    PYANNOTE_RS_TIMEOUT_SEC = int(os.getenv("PYANNOTE_RS_TIMEOUT_SEC", "180"))
    PYANNOTE_RS_MODEL_ID = os.getenv(
        "PYANNOTE_RS_MODEL_ID", "pyannote/speaker-diarization-community-1"
    ).strip()
    PYANNOTE_RS_CACHE_DIR = os.getenv(
        "PYANNOTE_RS_CACHE_DIR", os.path.join(MODEL_PATH, "hf")
    ).strip()

    # pyannote.audio backend (v4+: community-1 по умолчанию, legacy 3.1 через env)
    PYANNOTE_AUDIO_MODEL_ID = os.getenv(
        "PYANNOTE_AUDIO_MODEL_ID", "pyannote/speaker-diarization-community-1"
    ).strip()
    PYANNOTE_AUDIO_DEVICE = os.getenv("PYANNOTE_AUDIO_DEVICE", "auto").strip().lower()
    PYANNOTE_AUDIO_CACHE_DIR = os.getenv(
        "PYANNOTE_AUDIO_CACHE_DIR", os.path.join(MODEL_PATH, "hf")
    ).strip()
    PYANNOTE_AUDIO_ALLOW_CPU = str_to_bool(
        os.getenv("PYANNOTE_AUDIO_ALLOW_CPU", "True")
    )
    PYANNOTE_HF_TOKEN = os.getenv("PYANNOTE_HF_TOKEN", "").strip()
    # Локальный путь к скачанной модели (offline-first). Пусто = загрузка из HF Hub.
    PYANNOTE_AUDIO_LOCAL_MODEL_PATH = os.getenv(
        "PYANNOTE_AUDIO_LOCAL_MODEL_PATH", ""
    ).strip()
    # Использовать exclusive_speaker_diarization из community-1 для ASR reconciliation
    PYANNOTE_AUDIO_USE_EXCLUSIVE = str_to_bool(
        os.getenv("PYANNOTE_AUDIO_USE_EXCLUSIVE", "True")
    )

    # WeSpeaker: предобученная модель (english=ResNet221_LM, chinese=ResNet34_LM, campplus, eres2net)
    WESPEAKER_MODEL = os.getenv("WESPEAKER_MODEL", "english").strip()
    # WeSpeaker: устройство (auto|cpu|cuda)
    WESPEAKER_DEVICE = os.getenv("WESPEAKER_DEVICE", "auto").strip()
    # WeSpeaker: алгоритм кластеризации (agglomerative|spectral)
    WESPEAKER_CLUSTERING = (
        os.getenv("WESPEAKER_CLUSTERING", "agglomerative").strip().lower()
    )
    # WeSpeaker: размер sliding window для извлечения эмбеддингов (сек)
    WESPEAKER_WINDOW_SECS = float(os.getenv("WESPEAKER_WINDOW_SECS", "1.5"))
    # WeSpeaker: шаг sliding window (сек)
    WESPEAKER_SHIFT_SECS = float(os.getenv("WESPEAKER_SHIFT_SECS", "0.75"))
    # WeSpeaker: минимальная длина подсегмента после кластеризации (сек)
    WESPEAKER_MIN_SUBSEG_SEC = float(os.getenv("WESPEAKER_MIN_SUBSEG_SEC", "0.4"))
    # WeSpeaker: размер батча для извлечения эмбеддингов
    WESPEAKER_BATCH_SIZE = int(os.getenv("WESPEAKER_BATCH_SIZE", "32"))
    # WeSpeaker: сглаживать fixed-k кластеры, чтобы убрать sliding-window ping-pong.
    WESPEAKER_SMOOTH_FIXED_K = str_to_bool(
        os.getenv("WESPEAKER_SMOOTH_FIXED_K", "True")
    )

    @staticmethod
    def compute_runtime_limits() -> dict:
        """Вычисляет согласованные лимиты параллелизма на всех уровнях.

        Вызывается один раз при старте. Возвращает словарь с лимитами,
        который используется init_torch(), task_executor и giga_am.
        """
        n_cpu = Config.detect_available_cpu_count()

        target_utilization = float(
            getattr(Config, "CPU_TARGET_UTILIZATION", 0.9) or 0.9
        )
        target_utilization = min(0.99, max(0.1, target_utilization))
        cpu_budget = max(1, math.floor(n_cpu * target_utilization))
        if n_cpu > 1:
            cpu_budget = min(cpu_budget, n_cpu - 1)
        cpu_budget = max(1, min(cpu_budget, n_cpu))

        preferred_threads_per_job = max(1, min(8, cpu_budget))

        configured_max_jobs = int(Config.MAX_CONCURRENT_JOBS)
        if configured_max_jobs > 0:
            max_jobs = max(1, configured_max_jobs)
        else:
            max_jobs = max(1, math.ceil(cpu_budget / preferred_threads_per_job))

        configured_torch_threads = int(Config.TORCH_NUM_THREADS)
        if configured_torch_threads > 0:
            torch_threads_per_job = max(1, configured_torch_threads)
        else:
            torch_threads_per_job = max(1, cpu_budget // max_jobs)

        asr_par = Config.ASR_SEGMENT_PARALLELISM
        if asr_par <= 0:
            if max_jobs > 1:
                asr_par = 1
            else:
                preferred_asr_parallelism = 6 if cpu_budget >= 8 else 4
                asr_par = max(1, min(cpu_budget, preferred_asr_parallelism))

        configured_diar_par = int(Config.DIARIZATION_MAX_PARALLEL)
        if configured_diar_par > 0:
            diar_par = max(1, configured_diar_par)
        else:
            diar_par = max(
                1,
                min(
                    max_jobs,
                    math.ceil(cpu_budget / max(1, torch_threads_per_job)),
                ),
            )

        has_cuda = False
        try:
            import torch as _torch

            has_cuda = _torch.cuda.is_available()
        except Exception:
            pass

        if has_cuda:
            torch_global_threads = max(1, min(n_cpu, torch_threads_per_job * max_jobs))
        elif configured_torch_threads > 0:
            torch_global_threads = max(1, min(n_cpu, torch_threads_per_job * max_jobs))
        else:
            torch_global_threads = max(
                1,
                min(cpu_budget, torch_threads_per_job * max_jobs),
            )

        limits = {
            "max_concurrent_jobs": max_jobs,
            "asr_segment_parallelism": asr_par,
            "diarization_max_parallel": diar_par,
            "torch_threads_per_job": torch_threads_per_job,
            "torch_global_threads": torch_global_threads,
            "total_cpu_capacity": torch_global_threads,
            "cpu_budget": cpu_budget,
            "cpu_target_utilization": target_utilization,
            "cpu_admission_enabled": bool(Config.CPU_ADMISSION_ENABLED),
            "cpu_admission_min_active_jobs": max(
                0, int(getattr(Config, "CPU_ADMISSION_MIN_ACTIVE_JOBS", 1) or 0)
            ),
            "cpu_count": n_cpu,
            "has_cuda": has_cuda,
        }
        logger.info(f"Runtime limits: {limits}")
        return limits

    # --- Подключение к Master (Node.js backend) ---
    NODE_ID = os.getenv("NODE_ID", "")  # уникальный id ноды; пусто = auto-generate
    NODE_TOKEN = os.getenv("NODE_TOKEN", "change_me_node_secret")
    MASTER_WS_URL = os.getenv("MASTER_WS_URL", "http://localhost:3000")
    NODE_MAX_QUEUE = int(os.getenv("NODE_MAX_QUEUE", "4"))
    NODE_CPU_LIMIT_CORES = int(os.getenv("NODE_CPU_LIMIT_CORES", "0"))  # 0 = auto
    NODE_MEM_LIMIT_MB = int(os.getenv("NODE_MEM_LIMIT_MB", "0"))  # 0 = auto
    HEARTBEAT_INTERVAL_SEC = int(os.getenv("HEARTBEAT_INTERVAL_SEC", "15"))

    # --- Безопасность и загрузка аудио по URL ---
    AUDIO_URL_ALLOWED_HOSTS = os.getenv("AUDIO_URL_ALLOWED_HOSTS", "").strip()
    # По умолчанию True для совместимости с Docker/внутренними сетями;
    # link-local / cloud metadata (169.254.0.0/16, fe80::/10, 0.0.0.0) блокируются всегда.
    AUDIO_URL_ALLOW_PRIVATE = str_to_bool(
        os.getenv("AUDIO_URL_ALLOW_PRIVATE", "True")
    )
    MAX_AUDIO_DOWNLOAD_MB = int(os.getenv("MAX_AUDIO_DOWNLOAD_MB", "200"))
    AUDIO_DOWNLOAD_TIMEOUT_SEC = int(
        os.getenv("AUDIO_DOWNLOAD_TIMEOUT_SEC", "120")
    )

    def validate_runtime_security(self=None) -> None:
        """Fail-fast проверка критичных security-настроек в prod/Docker."""
        target = self if self is not None else Config
        is_prod = (
            os.path.exists("/.dockerenv")
            or os.getenv("DOCKER_ENV", "false").strip().lower() == "true"
            or os.getenv("ENVIRONMENT", "").strip().lower() == "production"
            or os.getenv("NODE_ENV", "").strip().lower() == "production"
        )
        token = str(getattr(target, "NODE_TOKEN", "") or "").strip()
        if token in ("", "change_me_node_secret"):
            if is_prod:
                raise RuntimeError(
                    "NODE_TOKEN не задан или использует небезопасное значение по умолчанию "
                    "('change_me_node_secret') в production/Docker окружении. "
                    "Установите надёжный NODE_TOKEN в переменных окружения."
                )
            logger.warn(
                "NODE_TOKEN не задан или использует значение по умолчанию; "
                "для production/Docker необходимо задать уникальный NODE_TOKEN."
            )
