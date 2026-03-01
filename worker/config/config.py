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
IS_DOCKER = os.getenv("DOCKER_ENV", "false").lower() == "true" or os.path.exists("/.dockerenv")
IS_LOCAL = not IS_DOCKER

# Создание логгера
logger = NestLogger(
    name="Config",
    level="INFO",
    context="Config"
)

# Загрузка переменных из .env только в локальном режиме
env_loaded = False
if IS_LOCAL:
    env_path = BASE_DIR / ".env"
    env_loaded = load_dotenv(dotenv_path=env_path, override=True)
    if env_loaded:
        logger.info(f"Локальный режим: переменные окружения загружены из: {env_path}")
    else:
        logger.warn(f"Локальный режим: файл .env не найден по пути: {env_path}. Используются значения по умолчанию.")
else:
    logger.info("Docker режим: переменные окружения загружаются из окружения контейнера")


class Config:
    @staticmethod
    def str_to_bool(value):
        if isinstance(value, str):
            return value.lower() in ('true', '1', 't')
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
    # Длина сегмента в миллисекундах
    MAX_SEGMENT_LEN = os.getenv("MAX_SEGMENT_LEN", "10000")
    USE_SEGMENT_DELIMITERS = str_to_bool(
        os.getenv("USE_SEGMENT_DELIMITERS", "False"))
    USE_FP16 = str_to_bool(os.getenv("USE_FP16", "False"))
    CONCURRENT_TASKS = os.getenv("CONCURRENT_TASKS", 1)
    USE_VAD_ONNX = str_to_bool(os.getenv("USE_VAD_ONNX", "True"))
    VAD_MERGE_GAP_MS = int(os.getenv("VAD_MERGE_GAP_MS", "500"))
    # TORCH_NUM_THREADS: 0 = использовать все доступные CPU (рекомендуется для senko на многопроцессорном сервере)
    TORCH_NUM_THREADS = int(os.getenv("TORCH_NUM_THREADS", "0"))
    _interop = os.getenv("TORCH_NUM_INTEROP_THREADS", "").strip()
    TORCH_NUM_INTEROP_THREADS = int(_interop) if _interop.isdigit() else None
    USE_PUNCTUATION_RESTORATION = str_to_bool(
        os.getenv("USE_PUNCTUATION_RESTORATION", "True"))
    USE_ML_PUNCTUATION = str_to_bool(
        os.getenv("USE_ML_PUNCTUATION", "False"))
    PUNCTUATION_MODEL = os.getenv("PUNCTUATION_MODEL", None)
    LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO")

    # API
    # Поддержка обоих вариантов имени переменной (API_KEY или AUTH_TOKEN)
    API_KEY = os.getenv("API_KEY") or os.getenv("AUTH_TOKEN", "YOUR_API_KEY")
    
    # Database
    DATABASE_URL = os.getenv(
        "DATABASE_URL",
        "postgresql://user:password@localhost:5432/giga_am_api"
    )
    
    # Queue settings
    MAX_CONCURRENT_TRANSCRIPTIONS = int(os.getenv("MAX_CONCURRENT_TRANSCRIPTIONS", "4"))
    REALTIME_MAX_DURATION_SECONDS = int(os.getenv("REALTIME_MAX_DURATION_SECONDS", "180"))  # 3 минуты
    
    # Redis and Worker setup
    REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    SHARED_AUDIO_DIR = os.getenv("SHARED_AUDIO_DIR", "/tmp/giga_am_audio")
    TASK_RESULTS_DIR = os.getenv("TASK_RESULTS_DIR", "/tmp/giga_am_task_results")
    
    # Speaker diarization (senko)
    DIARIZATION_DEVICE = os.getenv("DIARIZATION_DEVICE", "auto")  # auto|cpu|cuda
    DIARIZATION_MAX_SPEAKERS = int(os.getenv("DIARIZATION_MAX_SPEAKERS", "6"))
    
    # Admin
    ADMIN_SECRET_KEY = os.getenv("ADMIN_SECRET_KEY", "change_this_secret_key_in_production")
    ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "admin")
    ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin")
    ADMIN_PASSWORD_HASH = os.getenv("ADMIN_PASSWORD_HASH", None)  # Если указан, используется хеш вместо пароля
    
    # --- Master/Slave cluster ---
    NODE_ROLE = os.getenv("NODE_ROLE", "master")  # master | slave
    NODE_ID = os.getenv("NODE_ID", "")  # уникальный id ноды; пусто = auto-generate
    NODE_TOKEN = os.getenv("NODE_TOKEN", "change_me_node_secret")
    MASTER_WS_URL = os.getenv("MASTER_WS_URL", "http://localhost:3000")
    MASTER_API_URL = os.getenv("MASTER_API_URL", "http://localhost:3000")
    NODE_MAX_QUEUE = int(os.getenv("NODE_MAX_QUEUE", "4"))
    NODE_CPU_LIMIT_CORES = int(os.getenv("NODE_CPU_LIMIT_CORES", "0"))  # 0 = auto
    NODE_MEM_LIMIT_MB = int(os.getenv("NODE_MEM_LIMIT_MB", "0"))  # 0 = auto
    LEASE_TTL_SEC = int(os.getenv("LEASE_TTL_SEC", "120"))
    HEARTBEAT_INTERVAL_SEC = int(os.getenv("HEARTBEAT_INTERVAL_SEC", "15"))
    SCHEDULER_TICK_SEC = int(os.getenv("SCHEDULER_TICK_SEC", "5"))
    MASTER_FALLBACK_MAX_JOBS = int(os.getenv("MASTER_FALLBACK_MAX_JOBS", "1"))

    # CORS
    @staticmethod
    def get_cors_origins() -> List[str]:
        """Получение списка разрешенных CORS адресов"""
        cors_origins_str = os.getenv("CORS_ORIGINS", "http://localhost:5173")
        origins = [origin.strip() for origin in cors_origins_str.split(",") if origin.strip()]
        return origins if origins else ["http://localhost:5173"]