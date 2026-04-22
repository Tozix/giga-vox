#!/usr/bin/env python3
"""
Предзагрузка моделей (ASR + WeSpeaker) для Docker-образа.

Запуск:
  python scripts/download_models.py --wespeaker english
  python scripts/download_models.py --wespeaker english --model-path ./models
  python scripts/download_models.py --pyannote-audio-model pyannote/speaker-diarization-3.1
"""

from __future__ import annotations

import argparse
import os
import sys
import tarfile
import urllib.request

_worker_root = os.path.realpath(os.path.join(os.path.dirname(__file__), ".."))
if _worker_root not in sys.path:
    sys.path.insert(0, _worker_root)


WESPEAKER_ASSETS = {
    "chinese": "cnceleb_resnet34.tar.gz",
    "english": "voxceleb_resnet221_LM.tar.gz",
    "campplus": "campplus_cn_common_200k.tar.gz",
    "eres2net": "eres2net_cn_commom_200k.tar.gz",
    "vblinkp": "voxblink2_samresnet34.zip",
    "vblinkf": "voxblink2_samresnet34_ft.zip",
}


def download_wespeaker(model_name: str, model_path: str) -> None:
    import requests

    model_dir = os.path.join(model_path, "wespeaker", model_name)
    os.makedirs(model_dir, exist_ok=True)

    if {"avg_model.pt", "config.yaml"}.issubset(set(os.listdir(model_dir))):
        print(f"  [wespeaker] {model_name}: уже есть в {model_dir}")
        return

    model_file = WESPEAKER_ASSETS.get(model_name)
    if not model_file:
        print(f"  [wespeaker] неизвестная модель: {model_name}")
        print(f"  Доступные: {list(WESPEAKER_ASSETS.keys())}")
        sys.exit(1)

    print(f"  [wespeaker] скачивание {model_name} (~80MB)...")
    response = requests.get(
        "https://modelscope.cn/api/v1/datasets/wenet/wespeaker_pretrained_models/oss/tree"
    )
    model_info = next(
        data for data in response.json()["Data"] if data["Key"] == model_file
    )
    model_url = model_info["Url"]

    archive_path = os.path.join(model_dir, model_file)
    print(f"  [wespeaker] URL: {model_url[:80]}...")
    urllib.request.urlretrieve(model_url, archive_path)

    if model_file.endswith(".tar.gz"):
        with tarfile.open(archive_path) as f:
            for member in f:
                if "/" not in member.name:
                    continue
                name = os.path.basename(member.name)
                fileobj = f.extractfile(member)
                if fileobj:
                    with open(os.path.join(model_dir, name), "wb") as writer:
                        writer.write(fileobj.read())

    print(f"  [wespeaker] {model_name} -> {model_dir}")
    try:
        os.remove(archive_path)
    except OSError:
        pass


def download_gigaam(model_path: str) -> None:
    from services.giga_am import GigaAMTranscriber

    print(f"  [gigaam] проверка моделей в {model_path}...")
    print("  [gigaam] модели будут скачаны при первом обращении (см. GigaAM)")


def download_pyannote_audio(model_id: str, cache_dir: str, token: str = "") -> None:
    try:
        from pyannote.audio import Pipeline
    except Exception as exc:
        print(f"  [pyannote.audio] пакет недоступен: {exc}")
        return

    kwargs = {"cache_dir": cache_dir}
    if token:
        kwargs["use_auth_token"] = token

    print(f"  [pyannote.audio] warmup model: {model_id}")
    Pipeline.from_pretrained(model_id, **kwargs)
    print(f"  [pyannote.audio] cache ready: {cache_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Предзагрузка моделей")
    parser.add_argument(
        "--wespeaker",
        default=None,
        help="Скачать модель WeSpeaker (english, chinese, campplus, eres2net)",
    )
    parser.add_argument(
        "--model-path",
        default="./models",
        help="Директория для моделей (default: ./models)",
    )
    parser.add_argument(
        "--pyannote-audio-model",
        default=None,
        help="Скачать pyannote.audio модель в cache",
    )
    parser.add_argument(
        "--hf-token",
        default="",
        help="HuggingFace token для pyannote.audio",
    )
    args = parser.parse_args()

    model_path = os.path.abspath(args.model_path)
    os.makedirs(model_path, exist_ok=True)

    if args.wespeaker:
        download_wespeaker(args.wespeaker, model_path)

    if args.pyannote_audio_model:
        download_pyannote_audio(
            model_id=args.pyannote_audio_model,
            cache_dir=os.path.join(model_path, "hf"),
            token=args.hf_token or os.getenv("PYANNOTE_HF_TOKEN", ""),
        )

    if not args.wespeaker and not args.pyannote_audio_model:
        parser.print_help()


if __name__ == "__main__":
    main()
