FROM python:3.10-slim

WORKDIR /app

# Install system dependencies for audio processing and pip git installs
RUN apt-get update && apt-get install -y \
    ffmpeg \
    libsndfile1 \
    git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV LOG_LEVEL="INFO"

CMD ["python", "main.py"]
