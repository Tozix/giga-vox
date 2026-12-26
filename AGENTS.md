# Giga-Vox - AGENTS.md

Distributed audio transcription system built around **GigaAM v4** with speaker diarization and optional operator voiceprint matching.

## Architecture

Three components:
1. **Backend (Master Node)**: NestJS 11 + PostgreSQL + Prisma 7 + Socket.IO (`/ws/node` namespace for worker nodes)
2. **Frontend (Dashboard)**: React 19 + Vite 7 + TailwindCSS 4
3. **Worker (Compute Node)**: Python 3.10+ + PyTorch >=2.6 + Socket.IO + GigaAM v4 (`v4_rnnt` default, `v4_ctc`, `multilingual_v2_rnnt`; legacy `v3_*`/`v2_*` accepted for API compatibility) + speaker diarization (`senko`, `wespeaker`, `pyannote`) + acoustic voiceprints (`worker/voiceprints/`)

### Documentation (`docs/`)
- [`docs/README.md`](docs/README.md) — documentation index
- [`docs/DIARIZATION.md`](docs/DIARIZATION.md) — diarization quality investigation, FID benchmarks, regression reports, non-overfit rules
- [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md) — operator voiceprint enrollment and acoustic `operator`/`client` role detection
- [`docs/PROD_UPGRADE.md`](docs/PROD_UPGRADE.md) — production rollout checklist for `.env` and Docker Compose
- [`docs/RECOMMENDATIONS.md`](docs/RECOMMENDATIONS.md) — audit findings, security hardening, and prioritized backlog

## Commands

### Backend (NestJS) — `cd backend`

```bash
npm run dev                 # Dev server (watch)
npm run build               # Production build
npm run lint                # ESLint --fix
npm run format              # Prettier

npx prisma generate         # Generate Prisma client
npx prisma migrate dev      # Dev migrations
npx prisma migrate deploy   # Prod migrations
npx prisma studio           # DB GUI

npm run test                # All unit tests (Jest)
npm run test:watch          # Watch mode
npm run test:cov            # Coverage
npm run test:e2e            # E2E tests

# Single test file / pattern:
npx jest path/to/file.spec.ts
npx jest --testNamePattern="should login"
```

### Frontend (React) — `cd frontend`

```bash
npm run dev                 # Vite dev server
npm run build               # tsc + Vite build
npm run lint                # ESLint (--max-warnings 0)
```

### Worker (Python)

```bash
# Local setup (cd worker)
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python main.py              # Run worker

# Unit tests & syntax check (from repo root)
python3 -m unittest discover -s worker/tests -v
python3 -m py_compile worker/config/config.py worker/services/giga_am.py worker/services/task_executor.py

# Manual ASR + diarization test (from worker/)
python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2
```

### Worker Quality Gates & Voiceprints (Docker)

```bash
# Strict FID regression evaluation
docker compose -f docker-compose.worker.yml exec worker \
  python scripts/evaluate_diarization_quality.py --golden test_data/reports/fid/ --download

# Official diarization quality gate (threshold 0.95)
docker compose -f docker-compose.worker.yml exec worker \
  bash scripts/diarization_quality_gate.sh

# Operator voiceprint enrollment (persisted via ./worker/voiceprints:/app/voiceprints)
docker compose -f docker-compose.worker.yml exec worker \
  python scripts/enroll_operator.py --company <company_id> --name "Мария" --audio /tmp/sample.mp3
docker compose -f docker-compose.worker.yml exec worker \
  python scripts/enroll_operator.py --company <company_id> --list
docker compose -f docker-compose.worker.yml exec worker \
  python scripts/enroll_operator.py --company <company_id> --name "Мария" --remove
```

## Code Style

### TypeScript General

- **Strict mode**: Enabled (frontend), partial (backend: `noImplicitAny: false`)
- **Type imports**: Use `import type` for type-only imports
- **Avoid `any`**: Rule is `off` in backend, but use typed DTOs/interfaces
- **Prefer explicit return types** for functions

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

**Error Handling**:
```typescript
// Services: return null/false for validation
// Controllers: throw HTTP exceptions
throw new UnauthorizedException('Invalid credentials');
```

**Swagger**: Always decorate endpoints:
```typescript
@ApiTags('Auth')
@ApiOperation({ summary: 'Login', description: '...' })
@ApiResponse({ status: 200, type: LoginResponseDto })
```

### Frontend (React)

**Imports**: External → Internal (`@/` alias)
```typescript
import { useState } from 'react'
import { useAuth } from '@/context/AuthContext'
```

**Formatting**: No semicolons, 2-space indent, single quotes, trailing commas
**Components**: PascalCase files, use `@/` path alias
**Error Handling**: try-catch with axios, display user-friendly messages

### Python (Worker)

**Imports**: `__future__` → stdlib → third-party → local
**Formatting**: 4-space indent, ~100 char lines, triple-double-quote docstrings
**Naming**: `snake_case` functions/variables, `PascalCase` classes, `UPPER_SNAKE_CASE` constants
**Type Hints**: Always use them
**Async**: `async/await` for I/O, `run_in_executor` for blocking calls

### Prisma/Database

- Use `@map("snake_case")` for columns, `@@map("table_names")` for tables
- Use `cuid()` for IDs, enums for status fields
- Index frequently queried fields

## Testing

- **Backend**: Jest (`*.spec.ts` alongside source, `*.e2e-spec.ts` in `test/`), Arrange-Act-Assert
- **Worker**: `unittest` (`worker/tests/`, run via `python3 -m unittest discover -s worker/tests -v`) + Docker diarization quality gates
- **Frontend**: `npm run build` (`tsc && vite build`) and `npm run lint`

## Environment

See `backend/.env.example` and `worker/.env.example` for complete templates.

- **Backend**: `DATABASE_URL`, `PORT`, `API_PUBLIC_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_TOKEN`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `CORS_ORIGINS`
- **Frontend**: `VITE_API_URL`, `VITE_APP_TITLE`
- **Worker**: `MASTER_WS_URL`, `NODE_TOKEN`, `NODE_ID`, `LOG_LEVEL`, `MODEL_TYPE` (`v4_rnnt` default), `DIARIZATION_BACKEND`, `PREPROCESSING_PROFILE`, `ROLE_LABELING_MODE`, `AUDIO_URL_ALLOWED_HOSTS`, `AUDIO_URL_ALLOW_PRIVATE`, `VOICEPRINT_ENABLED`, `VOICEPRINT_DIR`

## Common Tasks

1. **New API endpoint**: DTO → Controller (Swagger) → Service → Unit test
2. **New React component**: `src/components/` or `src/pages/`, TypeScript, TailwindCSS 4
3. **New DB model**: Update `backend/prisma/schema.prisma` → `prisma migrate dev` → `prisma generate`
4. **Debug worker**: `LOG_LEVEL=DEBUG`, check logs, test with `run_transcription_test.py` and `worker/tests/`
5. **Diarization / Voiceprints**: Follow [`docs/DIARIZATION.md`](docs/DIARIZATION.md) and [`docs/VOICEPRINT.md`](docs/VOICEPRINT.md)
