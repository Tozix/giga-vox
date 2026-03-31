# Giga-Vox - AGENTS.md

## Project Overview

Giga-Vox is a distributed audio transcription system using the GigaAM model. The project consists of three main components:

1. **Backend (Master Node)**: NestJS + PostgreSQL + Prisma
2. **Frontend (Dashboard)**: React + Vite + TailwindCSS
3. **Worker Nodes**: Python + PyTorch + Socket.IO

## Build/Lint/Test Commands

### Backend (NestJS)

```bash
# Navigate to backend directory
cd backend

# Install dependencies
npm install

# Development
npm run dev                 # Start with watch mode
npm run start:debug        # Start with debugger

# Build
npm run build              # Build for production
npm run start:prod         # Run production build

# Database (Prisma)
npx prisma generate        # Generate Prisma Client
npx prisma migrate dev     # Run migrations in dev
npx prisma migrate deploy  # Run migrations in prod
npx prisma db seed         # Seed database
npx prisma studio          # Open Prisma Studio

# Linting & Formatting
npm run lint               # Run ESLint with auto-fix
npm run format             # Run Prettier

# Testing
npm run test               # Run all unit tests
npm run test:watch         # Run tests in watch mode
npm run test:cov           # Run tests with coverage
npm run test:e2e           # Run e2e tests
npm run test:debug         # Debug tests

# Run a single test file
npx jest path/to/test.spec.ts
npx jest auth.controller.spec.ts

# Run a single test by name pattern
npx jest --testNamePattern="should login successfully"
```

### Frontend (React + Vite)

```bash
# Navigate to frontend directory
cd frontend

# Install dependencies
npm install

# Development
npm run dev                # Start Vite dev server

# Build
npm run build              # TypeScript check + Vite build
npm run preview            # Preview production build

# Linting
npm run lint               # Run ESLint
```

### Worker (Python)

```bash
# Navigate to worker directory
cd worker

# Create virtual environment
python3 -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate

# Install dependencies
pip install -r requirements.txt

# Run worker
python main.py

# Run transcription test (without Master)
python scripts/run_transcription_test.py /path/to/audio.wav --diarization --num-speakers 2

# Note: No formal test suite configured. Manual testing via scripts.
```

## Code Style Guidelines

### TypeScript (Backend & Frontend)

#### Import Organization

**Backend (NestJS):**
```typescript
// 1. External modules (NestJS, libraries)
import { Controller, Get, Post, Body } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';

// 2. Internal modules (relative paths)
import { AuthService } from './services/auth.service';
import { LoginDto } from './models/login.dto';
import type { AuthenticatedRequest } from './models/authenticated-request.interface';
```

**Frontend (React):**
```typescript
// 1. React and external libraries
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import axios from 'axios'

// 2. Internal modules (use @/ path alias)
import { AuthProvider } from '@/context/AuthContext'
import { config } from '@/config'
import type { LoginResponse } from '@/types/api'
```

#### Formatting

- **Quotes**: Single quotes for strings (Prettier config: `"singleQuote": true`)
- **Trailing Commas**: Always (Prettier config: `"trailingComma": "all"`)
- **Semicolons**: Omit in frontend, use in backend
- **Indentation**: 2 spaces (standard)
- **Type Imports**: Use `import type` for type-only imports

**Backend Example:**
```typescript
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
  }
}
```

**Frontend Example:**
```typescript
import { useAuth } from '@/context/AuthContext'
import { Navigate } from 'react-router-dom'

export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, loading } = useAuth()

  if (loading) {
    return <div>Loading...</div>
  }

  if (!isAuthenticated) return <Navigate to="/login" replace />

  return <>{children}</>
}
```

#### Naming Conventions

**Files:**
- Controllers: `*.controller.ts` (e.g., `auth.controller.ts`)
- Services: `*.service.ts` (e.g., `auth.service.ts`)
- DTOs: `*.dto.ts` (e.g., `login.dto.ts`)
- Interfaces: `*.interface.ts` (e.g., `authenticated-request.interface.ts`)
- React Components: PascalCase (e.g., `ProtectedRoute.tsx`)

**Classes & Interfaces:**
- Classes: PascalCase (e.g., `AuthService`, `LoginDto`)
- Interfaces: PascalCase with descriptive names (e.g., `AuthenticatedRequest`)
- DTOs: Suffix with `Dto` (e.g., `LoginDto`, `LoginResponseDto`)

**Variables & Functions:**
- Variables: camelCase (e.g., `userName`, `isAuthenticated`)
- Functions: camelCase (e.g., `validateAdmin`, `hashPassword`)
- Constants: UPPER_SNAKE_CASE for true constants, camelCase for config
- Private members: Prefix with underscore rarely used; prefer `private` keyword

**Database (Prisma):**
- Models: PascalCase (e.g., `TranscriptionTask`, `WorkerNode`)
- Fields: camelCase (e.g., `taskId`, `filePath`, `createdAt`)
- Use `@map("snake_case")` for database column names
- Enums: PascalCase (e.g., `TaskStatus`, `NodeStatus`)

#### TypeScript Types

- Use strict mode
- Prefer explicit return types for functions
- Use `type` for object shapes, `interface` for class contracts
- Avoid `any` (disabled via `@typescript-eslint/no-explicit-any: 'off'` - but should be used sparingly)
- Use union types for limited options
- Leverage Prisma generated types

```typescript
// Good
async function validateUser(username: string, password: string): Promise<User | null> {
  // ...
}

// Type for API responses
type TaskResponse = {
  id: string
  status: TaskStatus
  transcriptText?: string
}

// Interface for contracts
interface AuthenticatedRequest extends Request {
  user: { username: string; sub: string }
}
```

#### Error Handling

**Backend (NestJS):**
```typescript
// Use built-in HTTP exceptions
import { UnauthorizedException, NotFoundException, BadRequestException } from '@nestjs/common';

if (!user) {
  throw new UnauthorizedException('Invalid credentials');
}

// In services, return null/false for validation failures
async validateAdmin(username: string, password: string): Promise<{ username: string } | null> {
  // Return null if validation fails
  return null;
}

// In controllers, throw exceptions based on service results
const user = await this.authService.validateAdmin(username, password);
if (!user) {
  throw new UnauthorizedException('Invalid credentials');
}
```

**Frontend (React):**
```typescript
// Use try-catch with axios
try {
  const response = await api.post('/auth/login', credentials)
  return response.data
} catch (error) {
  if (axios.isAxiosError(error)) {
    const message = error.response?.data?.message || 'Login failed'
    throw new Error(message)
  }
  throw error
}
```

#### API Documentation (Swagger)

Always add Swagger decorators to controllers:

```typescript
@ApiTags('Authorization')
@Controller('api/v1/auth')
export class AuthController {
  @Post('login')
  @ApiOperation({
    summary: 'Login',
    description: 'Authenticate admin and receive JWT token.',
  })
  @ApiResponse({
    status: 200,
    description: 'Successful login',
    type: LoginResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid credentials',
  })
  async login(@Body() loginDto: LoginDto): Promise<LoginResponseDto> {
    // ...
  }
}
```

### Python (Worker)

#### Import Organization

```python
# 1. Future annotations
from __future__ import annotations

# 2. Standard library
import asyncio
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

# 3. Third-party libraries
import aiohttp
import torch
from pydantic import BaseModel

# 4. Local modules
from config.config import Config
from logger import NestLogger
from services.task_executor import execute_transcription
```

#### Formatting

- **Indentation**: 4 spaces
- **Quotes**: Single or double (be consistent)
- **Line Length**: ~100-120 characters (no strict limit)
- **Docstrings**: Use triple double quotes for modules, classes, functions

```python
"""
Module description.

Detailed explanation of the module purpose.
"""

def function_name(param: str) -> Optional[str]:
    """
    Brief description of function.
    
    Args:
        param: Description of parameter
        
    Returns:
        Description of return value
        
    Raises:
        ValueError: When param is invalid
    """
    if not param:
        return None
    return param.upper()
```

#### Naming Conventions

- **Variables/Functions**: snake_case (e.g., `node_id`, `execute_transcription`)
- **Classes**: PascalCase (e.g., `Config`, `TaskExecutor`)
- **Constants**: UPPER_SNAKE_CASE (e.g., `BASE_DIR`, `NODE_ID`)
- **Private functions**: Prefix with underscore (e.g., `_get_persistent_node_id`)

#### Type Hints

Always use type hints:

```python
from typing import Any, Dict, List, Optional, Tuple

def process_task(
    task_id: str,
    params: Dict[str, Any],
    timeout: Optional[int] = None,
) -> Tuple[bool, str]:
    """Process a transcription task."""
    # ...
    return True, "result"
```

#### Error Handling

```python
# Use try-except for expected errors
try:
    result = await execute_transcription(params)
except Exception as e:
    logger.error(f"Task failed: {e}")
    # Return error payload or re-raise
    
# Use early returns for validation
if not audio_path:
    logger.error("No audio path provided")
    return None
```

#### Async/Await

- Use `async/await` for I/O operations
- Use `asyncio` for concurrent operations
- Run blocking operations in executor:

```python
loop = asyncio.get_event_loop()
result = await loop.run_in_executor(None, blocking_function, arg1, arg2)
```

### Database (Prisma)

#### Schema Design

```prisma
model TranscriptionTask {
  id              String      @id @default(cuid())
  taskId          String      @unique @map("task_id") @db.VarChar(255)
  status          TaskStatus  @default(PENDING)
  createdAt       DateTime    @default(now()) @map("created_at")
  
  // Relations
  token           Token?      @relation(fields: [tokenId], references: [id])
  
  // Indexes
  @@index([taskId])
  @@map("transcription_tasks")
}
```

- Always use `@map("snake_case")` for column names
- Use `@@map("table_names")` for table names
- Add indexes for frequently queried fields
- Use enums for status fields
- Use `cuid()` for IDs

#### Migrations

```bash
# Create migration
npx prisma migrate dev --name add_task_events

# Apply migrations
npx prisma migrate deploy
```

## Testing Guidelines

### Backend (Jest)

- Unit tests: `*.spec.ts` files in `src/` alongside source files
- E2E tests: `*.e2e-spec.ts` files in `test/` directory
- Test structure: Arrange-Act-Assert pattern

```typescript
describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [AuthService, PrismaService, JwtService],
    }).compile();
    service = module.get<AuthService>(AuthService);
  });

  it('should validate admin credentials', async () => {
    const result = await service.validateAdmin('admin', 'password');
    expect(result).toBeDefined();
    expect(result.username).toBe('admin');
  });
});
```

### Frontend

- No formal test suite currently configured
- Manual testing via browser
- Consider adding Vitest for unit tests

### Worker

- No formal test suite
- Use `scripts/run_transcription_test.py` for manual testing
- Test with different audio files and configurations

## Environment Variables

### Backend (.env)

```bash
DATABASE_URL="postgresql://user:password@localhost:5432/giga_vox"
PORT=3000
JWT_SECRET="your-jwt-secret"
NODE_TOKEN="worker-auth-token"
ADMIN_USERNAME="admin"
ADMIN_PASSWORD="admin123"
```

### Frontend (.env)

```bash
VITE_API_URL="http://localhost:3000"
VITE_APP_TITLE="Giga-Vox"
```

### Worker (.env)

```bash
MASTER_WS_URL="http://localhost:3000"
NODE_TOKEN="worker-auth-token"
NODE_ID="worker-001"
LOG_LEVEL="INFO"
MODEL_TYPE="v2_rnnt"
```

## Common Tasks

### Add a new API endpoint

1. Create/update DTO in `models/` directory
2. Add controller method with Swagger decorators
3. Implement service logic
4. Add validation in DTOs using `class-validator`
5. Test with Swagger UI at `/api/docs`

### Add a new React component

1. Create component file in `src/components/` or `src/pages/`
2. Use TypeScript with proper prop types
3. Use `@/` path alias for imports
4. Follow TailwindCSS patterns from existing components

### Add a new database model

1. Update `prisma/schema.prisma`
2. Run `npx prisma migrate dev --name descriptive_name`
3. Run `npx prisma generate`
4. Update services to use new model

### Debug worker issues

1. Set `LOG_LEVEL=DEBUG` in `.env`
2. Check logs for detailed error messages
3. Test transcription independently with `scripts/run_transcription_test.py`
4. Verify model files exist in `models/` directory

## Deployment Notes

- Backend: Docker with multi-stage build, migrations run on startup
- Frontend: Built to static files, served by nginx or CDN
- Worker: Docker with GPU support (optional), connects to master via WebSocket
- All components use environment variables for configuration
- See `deploy-master.sh` and `deploy-worker.sh` for deployment scripts
