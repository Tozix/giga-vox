# Giga-Vox - AGENTS.md

Distributed CPU-only audio transcription system built around **GigaAM v4** (ONNX INT8) with Silero VAD, 3-level optional speaker diarization, and optional acoustic operator voiceprint matching.

## Architecture

Three components:
1. **Backend (Master Node)**: NestJS 12 + Node.js 24 Alpine + PostgreSQL 17 + Prisma 7.10.1 (`@prisma/adapter-pg`) + raw WebSocket `/ws/node` (`@nestjs/platform-ws` / `ws`, JSON `{ event, data }`) + Bearer-authenticated SSE (`/api/v1/transcription/events`, `/api/v1/transcription/task/:taskId/events`)
2. **Frontend (Dashboard)**: React 19.3 + Vite 8.4 + TailwindCSS 4.3 (`@tailwindcss/vite`) + TanStack Query 5 + Recharts 3 + `frontend/DESIGN.md`
3. **Worker (Compute Node)**: Go 1.26 CPU-only + `sherpa-onnx-go/v2` + `github.com/coder/websocket` + GigaAM v4 ONNX INT8 (`v4_rnnt` default, optional `v4_ctc`; legacy `v3_*`/`v2_*` mapped to `v4_rnnt` with warning) + Silero VAD ONNX + `ffmpeg` + optional CPU diarization (`-tags diarization`) and acoustic voiceprints (`worker/voiceprints/`) + hard CPU/RAM/RSS admission bounds

### Documentation (`docs/`)
- [`docs/README.md`](docs/README.md) — documentation index
- [`docs/DIARIZATION.md`](docs/DIARIZATION.md) — 3-level optional diarization architecture, build/runtime flags, FID dataset (`testdata/fid/`), non-overfit rules
- [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md) — acoustic operator voiceprint matching in Go (`worker/voiceprints/<company_id>.json`)
- [`docs/PROD_UPGRADE.md`](docs/PROD_UPGRADE.md) — production rollout & migration checklist (Node 24, raw `/ws/node`, Go CPU worker, cgroups, secrets)
- [`docs/RECOMMENDATIONS.md`](docs/RECOMMENDATIONS.md) — security hardening status, architecture notes, and prioritized backlog
- [`frontend/DESIGN.md`](frontend/DESIGN.md) — UI/UX design system, tokens, typography, and layout rules

## Commands

### Backend (NestJS 12) — `cd backend`

```bash
npm run dev                 # Dev server (watch)
npm run build               # Production build
npm run lint                # ESLint 10 (--fix)
npm run format              # Prettier

npx prisma validate         # Validate Prisma 7 schema
npx prisma generate         # Generate Prisma client
npx prisma migrate dev      # Dev migrations
npx prisma migrate deploy   # Prod migrations
npx prisma studio           # DB GUI

npm run test                # All unit tests (Jest)
npm run test:watch          # Watch mode
npm run test:cov            # Coverage
npm run test:e2e            # E2E tests

# Strict lint gate (0 warnings):
npx eslint "{src,test}/**/*.ts" --max-warnings 0
```

### Frontend (React 19.3 / Vite 8.4) — `cd frontend`

```bash
npm run dev                 # Vite dev server
npm run build               # tsc && vite build
npm run lint                # ESLint 10 (--max-warnings 0)
```

### Worker (Go 1.26 CPU-only) — `cd worker`

```bash
# Vet & unit tests (race detector)
go vet ./...
go test -race ./...

# Build default CPU ASR binaries (no diarization compiled in)
CGO_ENABLED=1 go build ./cmd/worker
CGO_ENABLED=1 go build ./cmd/transcribe-cli
CGO_ENABLED=0 go build ./cmd/download-models

# Build with optional CPU speaker diarization + voiceprints
CGO_ENABLED=1 go build -tags diarization ./cmd/worker
CGO_ENABLED=1 go build -tags diarization ./cmd/transcribe-cli

# Download GigaAM v4 + Silero VAD models (add --diarization for diarization models)
./download-models --dir ./models
./download-models --dir ./models --diarization

# Offline local transcription benchmark (outputs RTF, peak RSS, CPU time, text)
./transcribe-cli --audio /path/to/audio.wav --models-dir ./models
./transcribe-cli --audio /path/to/audio.wav --models-dir ./models --diarization --num-speakers 2 --json
```

### Docker Compose (Root)

```bash
# Master + PostgreSQL 17 (requires root .env from .env.example)
docker compose up -d --build
docker compose --profile debug up -d adminer

# CPU-only Worker (default: ENABLE_DIARIZATION=false, PRELOAD_MODELS=true)
docker compose -f docker-compose.worker.yml up -d --build

# CPU Worker with optional diarization baked in
ENABLE_DIARIZATION=true docker compose -f docker-compose.worker.yml up -d --build

# Run transcribe-cli inside worker container
docker compose -f docker-compose.worker.yml exec worker \
  transcribe-cli --audio /tmp/sample.wav --json
```

## Code Style

### TypeScript General

- **Strict mode**: Enabled; avoid `any` completely (0 ESLint errors/warnings in both `backend/` and `frontend/`)
- **Type imports**: Use `import type` for type-only imports
- **Prefer explicit return types** for public service/controller methods

### Backend (NestJS)

**Imports**: External → Internal (relative paths)
```typescript
import { Controller, Get } from '@nestjs/common';
import { AuthService } from './services/auth.service';
import type { User } from './models/user.interface';
```

**Formatting**: Semicolons required, 2-space indent, single quotes, trailing commas
**Files**: `*.controller.ts`, `*.service.ts`, `*.dto.ts`, `*.interface.ts`
**Naming**: Classes PascalCase, functions/variables camelCase, DTOs suffix `Dto`
**Security**: Global/controller `RolesGuard`, DB `Token.isActive` validation in `JwtStrategy`, `crypto.timingSafeEqual` for secrets, fail-fast weak-secret validation in production, Bearer-only auth (never tokens in query strings)
**Swagger**: Always decorate endpoints (`@ApiTags`, `@ApiOperation`, `@ApiResponse`)

### Frontend (React)

**Imports**: External → Internal (`@/` alias)
```typescript
import { useState } from 'react'
import { useAuth } from '@/context/AuthContext'
```

**Formatting**: No semicolons, 2-space indent, single quotes, trailing commas
**Architecture**: Shared UI primitives in `src/components/ui/`, domain slices in `src/features/`, design rules in `frontend/DESIGN.md`, lazy routes + `manualChunks` (no Vite chunk >500 kB)
**Realtime**: Fetch-based SSE with `Authorization: Bearer` header (`X-Accel-Buffering: no`) and polling fallback

### Go (Worker)

**Formatting**: Standard `gofmt` (`go vet ./...` clean)
**Imports**: stdlib → third-party → local (`github.com/tozix/giga-vox/worker/internal/...`)
**Logging**: Structured `log/slog` (never log `NODE_TOKEN` or auth headers)
**Build Tags**: Default `!diarization` (`internal/diarization/stub.go`) vs `//go:build diarization` (`internal/diarization/sherpa.go`)
**Resource Safety**: Always enforce `WORKER_MAX_CPU_CORES`, `WORKER_MAX_MEMORY_MB`, `debug.SetMemoryLimit(75%)`, RSS admission checks, timeouts, and `defer os.Remove` on temp files

### Prisma/Database

- Use `@map("snake_case")` for columns, `@@map("table_names")` for tables
- Use `cuid()` for IDs, enums for status fields, explicit `onDelete` policies on FKs
- Index frequently queried fields

## Testing

- **Worker**: `cd worker && go vet ./... && go test -race ./...`
- **Backend**: `cd backend && npx prisma validate && npm run build && npx eslint "{src,test}/**/*.ts" --max-warnings 0 && npm test`
- **Frontend**: `cd frontend && npm run build && npm run lint`
- **Golden FID metadata**: 7 JSON fixtures preserved in `testdata/fid/`

## Environment

See `.env.example`, `backend/.env.example`, `frontend/env.example`, and `worker/.env.example`.

- **Root / Master**: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `PORT`, `API_PUBLIC_URL`, `CORS_ORIGINS`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_TOKEN`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `DIARIZATION_FEATURE_ENABLED`, `UPLOAD_DIR`
- **Frontend**: `VITE_API_URL`, `VITE_APP_TITLE`
- **Worker**: `MASTER_WS_URL`, `API_PUBLIC_URL`, `NODE_TOKEN`, `NODE_ID`, `ENVIRONMENT`, `LOG_LEVEL`, `MODEL_TYPE`, `MODELS_DIR`, `GIGAAM_V4_MODEL_URL`, `MAX_SEGMENT_SEC`, `DIARIZATION_ENABLED`, `VOICEPRINT_ENABLED`, `VOICEPRINT_DIR`, `VOICEPRINT_THRESHOLD`, `WORKER_MAX_CPU_CORES`, `MAX_CONCURRENT_JOBS`, `ONNX_NUM_THREADS`, `FFMPEG_THREADS`, `WORKER_MAX_MEMORY_MB`, `MEMORY_ADMISSION_LIMIT_PCT`, `MAX_AUDIO_DOWNLOAD_MB`, `MAX_AUDIO_DURATION_SEC`, `AUDIO_DOWNLOAD_TIMEOUT_SEC`, `TASK_TIMEOUT_SEC`, `AUDIO_URL_ALLOW_PRIVATE`, `AUDIO_URL_ALLOWED_HOSTS`

## Common Tasks

1. **New API endpoint**: DTO → Controller (Swagger + Guards) → Service → Unit test
2. **New React view/component**: Follow `frontend/DESIGN.md`, reuse `src/components/ui/`, keep chunks <500 kB
3. **New DB model**: Update `backend/prisma/schema.prisma` → `npx prisma migrate dev` → `npx prisma generate`
4. **Debug worker**: `LOG_LEVEL=DEBUG`, run `transcribe-cli --audio ... --json`, check `go test -race ./...`
5. **Diarization / Voiceprints**: Follow [`docs/DIARIZATION.md`](docs/DIARIZATION.md) and [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md)
