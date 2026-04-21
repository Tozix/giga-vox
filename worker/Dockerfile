# ============================================================
# Worker Dockerfile
# Multi-stage: builder → runtime
# ============================================================
FROM python:3.10-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y \
    ffmpeg libsndfile1 git build-essential pkg-config libssl-dev curl \
    && rm -rf /var/lib/apt/lists/*

# Изоляция venv для независимости от системного Python
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Кэшируем pip wheel cache
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt


FROM python:3.10-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# Копируем виртуальное окружение из builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY . .

ENV LOG_LEVEL=INFO

CMD ["python", "main.py"]