FROM python:3.10-slim

WORKDIR /app

# Install system deps: audio, git для pip, g++ для сборки senko (диаризация)
RUN apt-get update && apt-get install -y \
    ffmpeg \
    libsndfile1 \
    git \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Убираем компилятор, чтобы уменьшить образ (опционально)
RUN apt-get update && apt-get purge -y build-essential && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

COPY . .

ENV LOG_LEVEL="INFO"

CMD ["python", "main.py"]
