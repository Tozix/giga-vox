import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { buildCorsOriginValidator } from './core/config/cors.config';
import {
  getServerLimits,
  type ServerLimits,
} from './core/config/server-limits';
import {
  DEFAULT_ASR_MODEL,
  LEGACY_ASR_MODELS,
  V4_ASR_MODELS,
} from './modules/tasks/models/asr-models';

function buildOpenApiDescription(limits: ServerLimits): string {
  const formats = limits.supportedAudioFormats.join(', ');
  const v4Models = V4_ASR_MODELS.join(', ');
  const legacyModels = LEGACY_ASR_MODELS.join(', ');

  return [
    'Машиночитаемая спецификация **Giga-Vox Master Node API (OpenAPI 3.0)** для распределённой CPU-only транскрибации на базе **GigaAM v4 (ONNX INT8)**.',
    '',
    '### Машиночитаемое обнаружение (для клиентов и AI-агентов)',
    '- Живая сводка сервера, лимитов и возможностей кластера (без авторизации): **`GET /api/v1/info`**',
    '- OpenAPI 3.0 JSON: **`GET /api/docs-json`**',
    '- OpenAPI 3.0 YAML: **`GET /api/docs-yaml`**',
    '- Swagger UI: **`GET /api/docs`**',
    '',
    '### Аутентификация',
    '- Все защищённые маршруты требуют заголовок **`Authorization: Bearer <API_TOKEN>`** (либо JWT администратора из `POST /api/v1/auth/login`).',
    '- Передача токена в query string **запрещена** (`queryTokenAllowed: false`) — в том числе для SSE-потоков.',
    '',
    '### Лимиты сервера',
    '| Параметр | Значение |',
    '| --- | --- |',
    `| Rate limit (HTTP) | **${limits.rateLimitMaxRequests} req / ${limits.rateLimitWindowSeconds} s** |`,
    `| Максимальный размер аудиофайла | **${limits.maxFileSizeMb} MB** |`,
    `| Максимальная длительность аудио | **${limits.maxAudioDurationSeconds} s** |`,
    `| Поддерживаемые аудиоформаты | \`${formats}\` |`,
    `| Таймаут аренды задачи воркером (lease) | **${limits.taskLeaseTimeoutSeconds} s** |`,
    `| Максимум попыток (\`maxAttempts\`) | **${limits.maxTaskAttempts}** |`,
    `| Хранение временных загрузок (orphan TTL) | **${limits.uploadRetentionHours} h** |`,
    '',
    '### Очередь FIFO (PostgreSQL) и жизненный цикл задачи',
    '- Все входящие задачи сохраняются в PostgreSQL со статусом **`PENDING`** и разбираются планировщиком `TaskScheduler` в порядке **FIFO** (`PENDING` → `PROCESSING` → `COMPLETED` / `FAILED`).',
    '- Пока все слоты воркеров заняты, новые задачи безопасно ждут в очереди.',
    `- При сбое воркера или истечении lease-таймаута (${limits.taskLeaseTimeoutSeconds} s) задача автоматически возвращается в \`PENDING\` до **${limits.maxTaskAttempts}** попыток.`,
    '- **Исключение (fail-fast):** при `diarizationEnabled=true` / `diarization_enabled=true` и недоступной диаризации задача не ставится в очередь — возвращается **`400 DIARIZATION_DISABLED`** или **`503 DIARIZATION_UNAVAILABLE`**.',
    '',
    '### Регистр полей (важно при интеграции!)',
    'Включён глобальный `ValidationPipe` с **`whitelist: true`** и **`forbidNonWhitelisted: true`** — лишние поля или поля в неверном регистре отклоняются с `400 Bad Request`:',
    '- **`POST /api/v1/transcription/submit`** (`multipart/form-data`) — поля в **`camelCase`**: `file`, `audioUrl`, `model`, `punctuationMode`, `diarizationEnabled`, `speakerMode`, `numSpeakers`, `maxSpeakers`.',
    '- **`POST /api/v1/transcription/transcribe/file`** (`multipart/form-data`) — поля в **`snake_case`**: `file`, `model`, `punctuation_mode`, `diarization_enabled`, `speaker_mode`, `num_speakers`, `max_speakers`.',
    '- **`POST /api/v1/transcription/transcribe/url`** (`application/json`) — поля в **`snake_case`**: `audio_url`, `model`, `punctuation_mode`, `diarization_enabled`, `speaker_mode`, `num_speakers`, `max_speakers`.',
    '',
    '### Realtime SSE-стриминг (предпочтительнее поллинга)',
    `- Чтобы не упираться в rate-limit (${limits.rateLimitMaxRequests} req/${limits.rateLimitWindowSeconds} s), подписывайтесь на SSE через \`fetch\` с заголовком \`Authorization: Bearer <token>\`:`,
    '  - **`GET /api/v1/transcription/events`** — поток событий кластера (для API-токенов фильтруется по `tokenId`).',
    '  - **`GET /api/v1/transcription/task/{taskId}/events`** — события одной задачи; сразу отправляет снимок `task.updated` и автоматически закрывается после `COMPLETED` или `FAILED`.',
    '- События SSE: **`task.updated`**, **`task.event`**, **`workers.updated`** (+ комментарий `: keepalive` каждые 15 с, заголовок `X-Accel-Buffering: no`).',
    '',
    '### Модели GigaAM v4, пунктуация и коды ошибок',
    `- **Модели GigaAM v4:** \`${v4Models}\` (по умолчанию \`${DEFAULT_ASR_MODEL}\`).`,
    `- **Legacy-алиасы (маппятся на \`${DEFAULT_ASR_MODEL}\`):** \`${legacyModels}\`.`,
    '- **Режимы пунктуации:** `basic`, `e2e`, `pro`, `none` (для коротких голосовых 30–60 с достаточно `model=v4_rnnt`, `punctuation_mode=basic`, `diarization_enabled=false`).',
    '- **Основные коды ошибок:**',
    '  - `400` — ошибка валидации / неверный кейс полей / неподдерживаемый формат / `DIARIZATION_DISABLED`',
    '  - `401` — отсутствует, недействителен или отозван Bearer-токен',
    '  - `403` — нет доступа к чужой задаче или требуется роль `ADMIN`',
    '  - `409` — дубликат уже активной задачи',
    '  - `429` — превышен rate-limit (выполните retry с экспоненциальным backoff)',
    '  - `503` — БД недоступна или `DIARIZATION_UNAVAILABLE` (нет онлайн-воркеров с диаризацией)',
  ].join('\n');
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  app.use(helmet());
  app.useWebSocketAdapter(new WsAdapter(app));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // CORS: список разрешённых origin из CORS_ORIGINS (+ localhost/127.0.0.1 в dev)
  app.enableCors({
    origin: buildCorsOriginValidator(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'Cache-Control',
      'Last-Event-ID',
    ],
  });

  // Swagger / OpenAPI 3.0 Configuration
  const serverLimits = getServerLimits();
  const config = new DocumentBuilder()
    .setTitle('Giga-Vox API')
    .setDescription(buildOpenApiDescription(serverLimits))
    .setVersion('2.0.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    jsonDocumentUrl: 'api/docs-json',
    yamlDocumentUrl: 'api/docs-yaml',
  });

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');

  logger.log(`Master node is running on http://localhost:${port}`);
  logger.log(`Swagger documentation: http://localhost:${port}/api/docs`);
  logger.log(`OpenAPI JSON: http://localhost:${port}/api/docs-json`);
}

void bootstrap();
