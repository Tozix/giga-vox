ARG ENABLE_DIARIZATION=false
ARG PRELOAD_MODELS=true
ARG GIGAAM_V4_MODEL_URL=""

FROM golang:1.26-bookworm AS builder

ARG TARGETARCH
ARG ENABLE_DIARIZATION
ARG PRELOAD_MODELS
ARG GIGAAM_V4_MODEL_URL

WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download github.com/coder/websocket github.com/k2-fsa/sherpa-onnx-go/v2 github.com/k2-fsa/sherpa-onnx-go-linux/v2

COPY cmd/ ./cmd/
COPY internal/ ./internal/

RUN set -eux; \
    BUILD_TAGS=""; \
    if [ "${ENABLE_DIARIZATION}" = "true" ]; then \
      BUILD_TAGS="-tags diarization"; \
    fi; \
    mkdir -p /out/lib /out/models; \
    CGO_ENABLED=1 go build -trimpath ${BUILD_TAGS} -ldflags="-s -w" -o /out/worker ./cmd/worker; \
    CGO_ENABLED=1 go build -trimpath ${BUILD_TAGS} -ldflags="-s -w" -o /out/transcribe-cli ./cmd/transcribe-cli; \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/download-models ./cmd/download-models; \
    case "${TARGETARCH:-amd64}" in \
      amd64) LIB_TRIPLE="x86_64-unknown-linux-gnu" ;; \
      arm64) LIB_TRIPLE="aarch64-unknown-linux-gnu" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    SHERPA_MOD_DIR="$(go list -m -f '{{.Dir}}' github.com/k2-fsa/sherpa-onnx-go-linux/v2)"; \
    cp -a "${SHERPA_MOD_DIR}/lib/${LIB_TRIPLE}"/*.so* /out/lib/

RUN set -eux; \
    if [ "${PRELOAD_MODELS}" = "true" ]; then \
      export GIGAAM_V4_MODEL_URL="${GIGAAM_V4_MODEL_URL}"; \
      if [ "${ENABLE_DIARIZATION}" = "true" ]; then \
        /out/download-models --dir /out/models --diarization; \
      else \
        /out/download-models --dir /out/models; \
      fi; \
    fi

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /out/lib/ /usr/local/lib/
RUN echo "/usr/local/lib" > /etc/ld.so.conf.d/sherpa-onnx.conf && ldconfig

COPY --from=builder /out/worker /usr/local/bin/worker
COPY --from=builder /out/transcribe-cli /usr/local/bin/transcribe-cli
COPY --from=builder /out/download-models /usr/local/bin/download-models
COPY --from=builder /out/models /app/models

# Verify shared libraries resolve and CLI starts cleanly
RUN ldd /usr/local/bin/worker && /usr/local/bin/transcribe-cli --help

RUN groupadd -r worker \
    && useradd -r -g worker -m -d /app worker \
    && mkdir -p /app/models /app/voiceprints \
    && chown -R worker:worker /app

ENV LD_LIBRARY_PATH=/usr/local/lib \
    ENVIRONMENT=production \
    MODELS_DIR=/app/models \
    VOICEPRINT_DIR=/app/voiceprints \
    DIARIZATION_ENABLED=false \
    VOICEPRINT_ENABLED=false

WORKDIR /app
USER worker

ENTRYPOINT ["/usr/local/bin/worker"]
