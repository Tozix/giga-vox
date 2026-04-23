# ============================================================
# Worker Dockerfile
# Multi-stage: builder → runtime
# ============================================================
FROM python:3.10-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y \
    ffmpeg libsndfile1 git build-essential pkg-config libssl-dev curl \
    && rm -rf /var/lib/apt/lists/*

ARG INSTALL_PYANNOTE_AUDIO=false
ARG INSTALL_PYANNOTE_RS=false

# Изоляция venv для независимости от системного Python
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Кэшируем pip wheel cache
COPY requirements.txt requirements-pyannote.txt ./
COPY scripts/install_pyannote_rs.sh ./scripts/install_pyannote_rs.sh
RUN pip install --no-cache-dir -r requirements.txt && \
    if [ "$INSTALL_PYANNOTE_AUDIO" = "true" ]; then pip install --no-cache-dir 'pyannote.audio>=4.0,<5.0'; fi && \
    if [ "$INSTALL_PYANNOTE_RS" = "true" ]; then \
        if ! (pip install --no-cache-dir 'pyannote-rs>=2.0.0' || INSTALL_DIR=/opt/venv/bin bash ./scripts/install_pyannote_rs.sh --force); then \
            echo "WARN: установка pyannote-rs (speed-tier) не удалась; воркер продолжит работу на альтернативных бэкендах диаризации"; \
        fi; \
    fi


FROM python:3.10-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# Копируем виртуальное окружение из builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY . .

ARG WESPEAKER_MODEL=english
RUN python scripts/download_models.py --wespeaker ${WESPEAKER_MODEL} || true

ENV LOG_LEVEL=INFO

CMD ["python", "main.py"]
