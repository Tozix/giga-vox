# Giga-Vox - AGENTS.md

Distributed audio transcription system (GigaAM model). Three components:
1. **Backend**: NestJS + PostgreSQL + Prisma
2. **Frontend**: React + Vite + TailwindCSS
3. **Worker**: Python + PyTorch + Socket.IO

## Commands

### Backend (NestJS) - `cd backend`

```bash
npm run dev                 # Dev server (watch)
npm run build               # Production build
npm run lint                # ESLint --fix
npm run format              # Prettier

npx prisma generate         # Generate Prisma client
npx prisma migrate dev      # Dev migrations
npx prisma migrate deploy   # Prod migrations
npx prisma studio           # DB GUI

npm run test                # All unit tests
npm run test:watch          # Watch mode
npm run test:cov            # Coverage
npm run test:e2e            # E2E tests

# Single test file:
npx jest path/to/file.spec.ts
# By test name:
npx jest --testNamePattern="should login"
```

### Frontend (React) - `cd frontend`

```bash
npm run dev                 # Vite dev server
npm run build               # tsc + Vite build
npm run lint                # ESLint
# No test suite configured
```

### Worker (Python) - `cd worker`

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python main.py              # Run worker
# Manual test:
python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2
```

## Code Style

### TypeScript General

- **Strict mode**: Enabled (frontend), partial (backend: `noImplicitAny: false`)
- **Type imports**: Use `import type` for type-only imports
- **Avoid `any`**: Rule is `off` but use sparingly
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
**Naming**: snake_case functions/variables, PascalCase classes, UPPER_SNAKE_CASE constants
**Type Hints**: Always use them
**Async**: `async/await` for I/O, `run_in_executor` for blocking calls

### Prisma/Database

- Use `@map("snake_case")` for columns, `@@map("table_names")` for tables
- Use `cuid()` for IDs, enums for status fields
- Index frequently queried fields

## Testing

- **Backend**: Jest, `*.spec.ts` alongside source, `*.e2e-spec.ts` in `test/`
- **Pattern**: Arrange-Act-Assert
- **Frontend/Worker**: No formal tests, manual testing only

## Environment

**Backend**: `DATABASE_URL`, `PORT`, `JWT_SECRET`, `NODE_TOKEN`, `ADMIN_USERNAME/PASSWORD`
**Frontend**: `VITE_API_URL`, `VITE_APP_TITLE`
**Worker**: `MASTER_WS_URL`, `NODE_TOKEN`, `NODE_ID`, `LOG_LEVEL`, `MODEL_TYPE`

## Common Tasks

1. **New API endpoint**: DTO → Controller (Swagger) → Service → Test
2. **New React component**: `src/components/` or `src/pages/`, TypeScript, TailwindCSS
3. **New DB model**: Update schema → `prisma migrate dev` → `prisma generate`
4. **Debug worker**: `LOG_LEVEL=DEBUG`, check logs, test with `run_transcription_test.py`


## vexp <!-- vexp v1.3.11 -->

**MANDATORY: use `run_pipeline` — do NOT grep or glob the codebase.**
vexp returns pre-indexed, graph-ranked context in a single call.

### Workflow
1. `run_pipeline` with your task description — ALWAYS FIRST (replaces all other tools)
2. Make targeted changes based on the context returned
3. `run_pipeline` again only if you need more context

### Available MCP tools
- `run_pipeline` — **PRIMARY TOOL**. Runs capsule + impact + memory in 1 call.
  Auto-detects intent. Includes file content. Example: `run_pipeline({ "task": "fix auth bug" })`
- `get_context_capsule` — lightweight, for simple questions only
- `get_impact_graph` — impact analysis of a specific symbol
- `search_logic_flow` — execution paths between functions
- `get_skeleton` — compact file structure
- `index_status` — indexing status
- `get_session_context` — recall observations from sessions
- `search_memory` — cross-session search
- `save_observation` — persist insights (prefer run_pipeline's observation param)

### Agentic search
- Do NOT use built-in file search, grep, or codebase indexing — always call `run_pipeline` first
- If you spawn sub-agents or background tasks, pass them the context from `run_pipeline`
  rather than letting them search the codebase independently

### Smart Features
Intent auto-detection, hybrid ranking, session memory, auto-expanding budget.

### Multi-Repo
`run_pipeline` auto-queries all indexed repos. Use `repos: ["alias"]` to scope. Run `index_status` to see aliases.
<!-- /vexp -->