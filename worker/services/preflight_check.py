from __future__ import annotations

import importlib.util
import os
import platform
import sys
from typing import Any, Dict

from config.config import Config
from logger import NestLogger


def _module_available(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return name in sys.modules


def run_preflight_check(config: Config) -> Dict[str, Any]:
    logger = NestLogger(name="Preflight", level=config.LOG_LEVEL, context="Preflight")

    arch_raw = platform.machine().lower()
    if "aarch64" in arch_raw or "arm64" in arch_raw:
        arch = "arm64"
    elif "x86_64" in arch_raw or "amd64" in arch_raw:
        arch = "x86_64"
    else:
        arch = arch_raw

    results: Dict[str, Any] = {
        "arch": arch,
        "platform": sys.platform,
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "backends": {},
        "warnings": [],
        "errors": [],
    }

    try:
        import torch

        results["torch_version"] = torch.__version__
        results["cuda_available"] = torch.cuda.is_available()
        if torch.cuda.is_available():
            results["cuda_device"] = torch.cuda.get_device_name(0)
    except Exception as e:
        results["errors"].append(f"torch не доступен: {e}")

    try:
        import torchaudio

        results["torchaudio_version"] = torchaudio.__version__
    except Exception:
        results["warnings"].append("torchaudio не доступен")

    try:
        import onnxruntime

        results["onnxruntime_version"] = onnxruntime.__version__
    except Exception:
        results["warnings"].append("onnxruntime не доступен")

    results["backends"]["senko"] = _module_available("senko")
    results["backends"]["wespeaker"] = _module_available("wespeaker")

    import shutil

    pyannote_rs_binary = str(getattr(config, "PYANNOTE_RS_BINARY", "pyannote-rs"))
    pyannote_rs_resolved = (
        pyannote_rs_binary
        if os.path.isabs(pyannote_rs_binary)
        else shutil.which(pyannote_rs_binary)
    )
    results["backends"]["pyannote_rs"] = bool(
        pyannote_rs_resolved
        and os.path.exists(pyannote_rs_resolved)
        and os.access(pyannote_rs_resolved, os.X_OK)
    )
    if results["backends"]["pyannote_rs"]:
        results["pyannote_rs_binary"] = pyannote_rs_resolved

    pyannote_audio_installed = _module_available("pyannote.audio")
    results["backends"]["pyannote_audio"] = pyannote_audio_installed
    if pyannote_audio_installed:
        try:
            import pyannote.audio

            results["pyannote_audio_version"] = getattr(
                pyannote.audio, "__version__", "unknown"
            )
        except Exception:
            pass

    hf_token = (
        str(getattr(config, "PYANNOTE_HF_TOKEN", "")).strip()
        or os.getenv("HF_TOKEN", "").strip()
        or os.getenv("HUGGINGFACE_HUB_TOKEN", "").strip()
    )
    local_model = str(getattr(config, "PYANNOTE_AUDIO_LOCAL_MODEL_PATH", "")).strip()
    results["hf_token_configured"] = bool(hf_token)
    results["local_model_configured"] = bool(local_model)

    if pyannote_audio_installed and not hf_token and not local_model:
        model_id = str(
            getattr(
                config,
                "PYANNOTE_AUDIO_MODEL_ID",
                "pyannote/speaker-diarization-community-1",
            )
        )
        if model_id.startswith("pyannote/"):
            results["warnings"].append(
                "pyannote.audio установлен, но PYANNOTE_HF_TOKEN не задан и "
                "PYANNOTE_AUDIO_LOCAL_MODEL_PATH пуст — загрузка модели из HF Hub невозможна"
            )

    try:
        import torchcodec

        results["torchcodec_available"] = True
    except Exception:
        results["torchcodec_available"] = False
        results["warnings"].append(
            "torchcodec не доступен (pyannote.audio использует torchaudio fallback)"
        )

    try:
        import silero_vad

        results["silero_vad_available"] = True
    except Exception:
        results["warnings"].append("silero_vad не доступен")

    if arch == "arm64":
        if os.environ.get("NUMBA_DISABLE_JIT") != "1":
            results["warnings"].append(
                "ARM64: NUMBA_DISABLE_JIT не установлен — "
                "возможны ошибки при импорте senko (устанавливается автоматически)"
            )

    profile = str(getattr(config, "DIARIZATION_PROFILE", "auto")).strip().lower()
    backend = str(getattr(config, "DIARIZATION_BACKEND", "senko")).strip().lower()
    results["profile"] = profile
    results["backend"] = backend

    if profile in ("accuracy_cpu", "balanced_cpu"):
        if not pyannote_audio_installed:
            results["warnings"].append(
                f"Профиль={profile} рекомендует pyannote_audio, но пакет не установлен. "
                "Установите: pip install -r requirements-pyannote.txt"
            )
        if pyannote_audio_installed and not hf_token and not local_model:
            results["warnings"].append(
                f"Профиль={profile} требует HF токен или локальную модель для pyannote_audio"
            )

    logger.info("Preflight: arch=%s, backends=%s", arch, results["backends"])
    for w in results["warnings"]:
        logger.warn("Preflight: %s", w)
    for e in results["errors"]:
        logger.error("Preflight: %s", e)

    if not results["errors"]:
        logger.info("Preflight check пройден успешно")
    else:
        logger.error(
            "Preflight check обнаружил критические ошибки: %s", results["errors"]
        )

    return results
