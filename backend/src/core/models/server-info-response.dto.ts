import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { ClusterDiarizationReason } from '../../modules/workers/models/worker-capabilities.dto';

export class ServerInfoServiceDto {
  @ApiProperty({ description: 'Название сервиса', example: 'Giga-Vox' })
  name: string;

  @ApiProperty({ description: 'Версия API', example: '2.0.0' })
  version: string;

  @ApiProperty({
    description: 'Движок распознавания речи',
    example: 'GigaAM v4 (ONNX INT8 / CPU)',
  })
  engine: string;

  @ApiProperty({
    description: 'Стек выполнения Master и воркеров',
    example: 'NestJS 12 + Go 1.26 CPU Workers',
  })
  runtime: string;
}

export class ServerInfoAuthDto {
  @ApiProperty({ description: 'Схема аутентификации', example: 'Bearer' })
  scheme: string;

  @ApiProperty({
    description: 'Формат заголовка авторизации',
    example: 'Authorization: Bearer <API_TOKEN>',
  })
  header: string;

  @ApiProperty({
    description: 'Разрешена ли передача токена в query string (всегда false)',
    example: false,
  })
  queryTokenAllowed: boolean;

  @ApiProperty({
    description: 'Примечание по передаче токена',
    example:
      'Передавайте API-токен или JWT строго в заголовке Authorization: Bearer <token>; передача токена в query string запрещена.',
  })
  note: string;
}

export class ServerInfoLimitsDto {
  @ApiProperty({
    description: 'Максимум HTTP-запросов в окне rate-limit',
    example: 120,
  })
  rateLimitMaxRequests: number;

  @ApiProperty({
    description: 'Длительность окна rate-limit в секундах',
    example: 60,
  })
  rateLimitWindowSeconds: number;

  @ApiProperty({
    description: 'Максимальный размер загружаемого аудиофайла (МБ)',
    example: 200,
  })
  maxFileSizeMb: number;

  @ApiProperty({
    description: 'Максимальная длительность аудиозаписи (сек)',
    example: 7200,
  })
  maxAudioDurationSeconds: number;

  @ApiProperty({
    description: 'Таймаут аренды (lease) задачи воркером (сек)',
    example: 1800,
  })
  taskLeaseTimeoutSeconds: number;

  @ApiProperty({
    description: 'Максимальное количество попыток выполнения задачи',
    example: 3,
  })
  maxTaskAttempts: number;

  @ApiProperty({
    description: 'Срок хранения загруженных аудиофайлов на диске (часы)',
    example: 24,
  })
  uploadRetentionHours: number;

  @ApiProperty({
    description: 'Поддерживаемые расширения аудиофайлов (без точки)',
    type: [String],
    example: [
      'aac',
      'amr',
      'flac',
      'm4a',
      'mp3',
      'mp4',
      'oga',
      'ogg',
      'opus',
      'wav',
      'webm',
      'wma',
    ],
  })
  supportedAudioFormats: string[];
}

export class ServerInfoQueueDto {
  @ApiProperty({ description: 'Порядок разбора очереди', example: 'fifo' })
  mode: string;

  @ApiProperty({
    description: 'Хранилище очереди задач',
    example: 'postgresql',
  })
  storage: string;

  @ApiProperty({
    description: 'Автоматический возврат задачи в PENDING при сбое воркера',
    example: true,
  })
  autoRetryOnWorkerFailure: boolean;

  @ApiProperty({
    description: 'Максимальное число попыток выполнения задачи',
    example: 3,
  })
  maxAttempts: number;

  @ApiProperty({
    description: 'Поведение при запросе диаризации, когда она недоступна',
    example:
      'fail-fast (400 DIARIZATION_DISABLED / 503 DIARIZATION_UNAVAILABLE)',
  })
  diarizationUnavailableBehavior: string;
}

export class ServerInfoClusterDto {
  @ApiProperty({ description: 'Количество онлайн-воркеров', example: 1 })
  onlineWorkers: number;

  @ApiProperty({ description: 'Общее число слотов обработки', example: 1 })
  totalSlots: number;

  @ApiProperty({ description: 'Свободные слоты обработки', example: 1 })
  availableSlots: number;

  @ApiProperty({
    description: 'Доступные ASR-модели кластера',
    type: [String],
    example: ['v4_rnnt'],
  })
  models: string[];

  @ApiProperty({
    description: 'ASR-модель по умолчанию',
    example: 'v4_rnnt',
  })
  defaultModel: string;

  @ApiProperty({
    description: 'Включён ли глобальный feature-flag диаризации',
    example: false,
  })
  diarizationFeatureEnabled: boolean;

  @ApiProperty({
    description: 'Доступна ли диаризация в кластере прямо сейчас',
    example: false,
  })
  diarizationAvailable: boolean;

  @ApiPropertyOptional({
    description: 'Причина недоступности диаризации (null если доступна)',
    enum: [
      'disabled_by_feature_flag',
      'no_online_workers',
      'no_capable_worker',
    ],
    nullable: true,
    example: 'disabled_by_feature_flag',
  })
  diarizationReason: ClusterDiarizationReason | null;

  @ApiProperty({
    description:
      'Поддерживаемые legacy-алиасы моделей (автоматически маппятся на v4_rnnt)',
    type: [String],
    example: [
      'v3_e2e_rnnt',
      'v3_e2e_ctc',
      'v3_rnnt',
      'v3_ctc',
      'v2_rnnt',
      'v2_ctc',
    ],
  })
  legacyModelAliases: string[];

  @ApiProperty({
    description: 'Поддерживаемые режимы пунктуации',
    type: [String],
    example: ['basic', 'e2e', 'pro', 'none'],
  })
  punctuationModes: string[];
}

export class ServerInfoEndpointsDto {
  @ApiProperty({
    description: 'OpenAPI 3.0 спецификация в JSON',
    example: '/api/docs-json',
  })
  openapiJson: string;

  @ApiProperty({
    description: 'OpenAPI 3.0 спецификация в YAML',
    example: '/api/docs-yaml',
  })
  openapiYaml: string;

  @ApiProperty({
    description: 'Интерактивный Swagger UI',
    example: '/api/docs',
  })
  swaggerUi: string;

  @ApiProperty({
    description: 'Проверка здоровья сервиса и БД',
    example: '/api/health',
  })
  health: string;

  @ApiProperty({
    description: 'Публичная информация о сервере, лимитах и кластере',
    example: '/api/v1/info',
  })
  info: string;

  @ApiProperty({
    description: 'Постановка задачи в очередь (multipart/form-data, camelCase)',
    example: '/api/v1/transcription/submit',
  })
  submit: string;

  @ApiProperty({
    description: 'Транскрибация файла (multipart/form-data, snake_case)',
    example: '/api/v1/transcription/transcribe/file',
  })
  transcribeFile: string;

  @ApiProperty({
    description: 'Транскрибация по URL (application/json, snake_case)',
    example: '/api/v1/transcription/transcribe/url',
  })
  transcribeUrl: string;

  @ApiProperty({
    description: 'Получение статуса и результата задачи',
    example: '/api/v1/transcription/task/{taskId}',
  })
  taskStatus: string;

  @ApiProperty({
    description: 'Повторный запуск задачи со статусом FAILED',
    example: '/api/v1/transcription/task/{taskId}/retry',
  })
  taskRetry: string;

  @ApiProperty({
    description: 'SSE-поток событий кластера (Bearer)',
    example: '/api/v1/transcription/events',
  })
  eventsStream: string;

  @ApiProperty({
    description: 'SSE-поток событий конкретной задачи (Bearer)',
    example: '/api/v1/transcription/task/{taskId}/events',
  })
  taskEventsStream: string;
}

export class ServerInfoResponseDto {
  @ApiProperty({
    description: 'Общие сведения о сервисе',
    type: ServerInfoServiceDto,
  })
  service: ServerInfoServiceDto;

  @ApiProperty({
    description: 'Параметры аутентификации',
    type: ServerInfoAuthDto,
  })
  auth: ServerInfoAuthDto;

  @ApiProperty({
    description: 'Актуальные лимиты сервера',
    type: ServerInfoLimitsDto,
  })
  limits: ServerInfoLimitsDto;

  @ApiProperty({
    description: 'Параметры очереди и повторных попыток',
    type: ServerInfoQueueDto,
  })
  queue: ServerInfoQueueDto;

  @ApiProperty({
    description: 'Живые возможности кластера и поддерживаемые модели',
    type: ServerInfoClusterDto,
  })
  cluster: ServerInfoClusterDto;

  @ApiProperty({
    description: 'Карта основных HTTP и SSE маршрутов API',
    type: ServerInfoEndpointsDto,
  })
  endpoints: ServerInfoEndpointsDto;

  @ApiProperty({
    description: 'Практические правила интеграции для клиентов и AI-агентов',
    type: [String],
  })
  integrationNotes: string[];
}
