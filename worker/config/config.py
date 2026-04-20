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

    # GigaAM (https://github.com/salute-developers/GigaAM)
    # ASR-модели, доступные для выбора в запросе
    ASR_MODELS = ("v2_ctc", "v2_rnnt", "v3_ctc", "v3_rnnt", "v3_e2e_ctc", "v3_e2e_rnnt")
    # Дефолтная модель, если клиент не передал model (обратная совместимость)
    MODEL_TYPE = os.getenv("MODEL_TYPE", "v2_rnnt")
    MODEL_PATH = os.getenv("MODEL_PATH", "./models")
    MIN_SILENCE_LEN = os.getenv("MIN_SILENCE_LEN", 1000)
    SILENCE_THRESH = os.getenv("SILENCE_THRESH", -40)
    # Длина сегмента в миллисекундах (0 = без лимита)
    MAX_SEGMENT_LEN = int(os.getenv("MAX_SEGMENT_LEN", "60000"))
    USE_SEGMENT_DELIMITERS = str_to_bool(os.getenv("USE_SEGMENT_DELIMITERS", "False"))
    USE_FP16 = str_to_bool(os.getenv("USE_FP16", "False"))
    CONCURRENT_TASKS = int(os.getenv("CONCURRENT_TASKS", "1"))
    USE_VAD_ONNX = str_to_bool(os.getenv("USE_VAD_ONNX", "True"))
    VAD_MERGE_GAP_MS = int(os.getenv("VAD_MERGE_GAP_MS", "500"))
    # TORCH_NUM_THREADS: 0 = использовать все доступные CPU (рекомендуется для senko на многопроцессорном сервере)
    TORCH_NUM_THREADS = int(os.getenv("TORCH_NUM_THREADS", "0"))
    _interop = os.getenv("TORCH_NUM_INTEROP_THREADS", "").strip()
    TORCH_NUM_INTEROP_THREADS = int(_interop) if _interop.isdigit() else None
    USE_PUNCTUATION_RESTORATION = str_to_bool(
        os.getenv("USE_PUNCTUATION_RESTORATION", "True")
    )
    USE_ML_PUNCTUATION = str_to_bool(os.getenv("USE_ML_PUNCTUATION", "False"))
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
    DIARIZATION_VAD_THRESHOLD = float(os.getenv("DIARIZATION_VAD_THRESHOLD", "0.45"))
    # VAD минимальная пауза между речевыми сегментами (мс). Меньше = больше разбиений.
    DIARIZATION_VAD_MIN_SILENCE_MS = int(
        os.getenv("DIARIZATION_VAD_MIN_SILENCE_MS", "50")
    )
    # VAD минимальная длительность речевого сегмента (мс). Меньше = короче реплики.
    DIARIZATION_VAD_MIN_SPEECH_MS = int(
        os.getenv("DIARIZATION_VAD_MIN_SPEECH_MS", "150")
    )
    # Senko: максимальный gap (сек) для слияния сегментов одного спикера. Меньше = больше сегментов.
    DIARIZATION_MERGE_GAP_SEC = float(os.getenv("DIARIZATION_MERGE_GAP_SEC", "1.5"))
    # Senko: минимальная длительность сегмента (сек). Короче — удаляются. Меньше = сохраняем короткие реплики.
    DIARIZATION_MIN_SEGMENT_SEC = float(os.getenv("DIARIZATION_MIN_SEGMENT_SEC", "0.3"))
    # Worker: gap для слияния одного спикера в normalize_segments_for_transcript (мс).
    DIARIZATION_WORKER_MERGE_GAP_MS = int(
        os.getenv("DIARIZATION_WORKER_MERGE_GAP_MS", "500")
    )
    # Worker: минимальная длительность реплики в normalize_segments_for_transcript (мс).
    DIARIZATION_WORKER_MIN_TURN_MS = int(
        os.getenv("DIARIZATION_WORKER_MIN_TURN_MS", "300")
    )

    # --- Подключение к Master (Node.js backend) ---
    NODE_ID = os.getenv("NODE_ID", "")  # уникальный id ноды; пусто = auto-generate
    NODE_TOKEN = os.getenv("NODE_TOKEN", "change_me_node_secret")
    MASTER_WS_URL = os.getenv("MASTER_WS_URL", "http://localhost:3000")
    NODE_MAX_QUEUE = int(os.getenv("NODE_MAX_QUEUE", "4"))
    NODE_CPU_LIMIT_CORES = int(os.getenv("NODE_CPU_LIMIT_CORES", "0"))  # 0 = auto
    NODE_MEM_LIMIT_MB = int(os.getenv("NODE_MEM_LIMIT_MB", "0"))  # 0 = auto
    HEARTBEAT_INTERVAL_SEC = int(os.getenv("HEARTBEAT_INTERVAL_SEC", "15"))
