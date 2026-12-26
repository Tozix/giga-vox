import { Controller, Get, HttpStatus, Logger, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AppService } from './app.service';
import { getServerLimits } from './core/config/server-limits';
import { HealthResponseDto } from './core/models/health-response.dto';
import { ServerInfoResponseDto } from './core/models/server-info-response.dto';
import { PrismaService } from './core/prisma/prisma.service';
import { LEGACY_ASR_MODELS } from './modules/tasks/models/asr-models';
import { WorkersService } from './modules/workers/services/workers.service';

const PUNCTUATION_MODES = ['basic', 'e2e', 'pro', 'none'] as const;

@ApiTags('Система')
@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    private readonly appService: AppService,
    private readonly workersService: WorkersService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('api/health')
  @ApiOperation({
    summary: 'Проверка здоровья API',
    description:
      'Проверяет подключение к PostgreSQL (SELECT 1), состояние планировщика, ' +
      'онлайн-воркеров и доступность диаризации. Возвращает 503 при недоступности БД.',
  })
  @ApiResponse({
    status: 200,
    description: 'Статус системных компонентов (БД доступна)',
    type: HealthResponseDto,
  })
  @ApiResponse({
    status: 503,
    description: 'БД недоступна (db: down)',
    type: HealthResponseDto,
  })
  async getHealth(
    @Res({ passthrough: true }) res?: Response,
  ): Promise<HealthResponseDto> {
    const diarizationFeatureEnabled =
      this.workersService.isDiarizationFeatureEnabled();

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (error: unknown) {
      this.logger.error(
        `Health check DB ping failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      res?.status(HttpStatus.SERVICE_UNAVAILABLE);
      return {
        status: 'degraded',
        scheduler_running: true,
        online_slaves: 0,
        slave_ids: [],
        db: 'down',
        onlineWorkers: 0,
        diarizationAvailable: false,
        diarizationFeatureEnabled,
      };
    }

    const [nodes, capabilities] = await Promise.all([
      this.workersService.getOnlineNodes(),
      this.workersService.getClusterCapabilities(),
    ]);

    const slaveIds = nodes.map((node) => node.nodeId);

    return {
      status: 'healthy',
      scheduler_running: true,
      online_slaves: capabilities.onlineWorkers,
      slave_ids: slaveIds,
      db: 'up',
      onlineWorkers: capabilities.onlineWorkers,
      diarizationAvailable: capabilities.diarizationAvailable,
      diarizationFeatureEnabled: capabilities.diarizationFeatureEnabled,
    };
  }

  @Get('api/v1/info')
  @ApiOperation({
    summary: 'Информация о сервере, лимитах и возможностях кластера',
    description:
      'Публичная ручка (без авторизации и секретов) для интеграторов и AI-агентов. ' +
      'Возвращает актуальные лимиты (rate-limit, размер и длительность файлов, форматы, lease, попытки), ' +
      'живые возможности кластера (воркеры, слоты, модели, диаризация), карту эндпоинтов и правила интеграции.',
  })
  @ApiResponse({
    status: 200,
    description: 'Метаданные сервера, лимиты, возможности кластера и эндпоинты',
    type: ServerInfoResponseDto,
  })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit)',
  })
  async getInfo(): Promise<ServerInfoResponseDto> {
    const [limits, capabilities] = await Promise.all([
      Promise.resolve(getServerLimits()),
      this.workersService.getClusterCapabilities(),
    ]);

    return {
      service: {
        name: 'Giga-Vox',
        version: '2.0.0',
        engine: 'GigaAM v4 (ONNX INT8 / CPU)',
        runtime: 'NestJS 12 + Go 1.26 CPU Workers',
      },
      auth: {
        scheme: 'Bearer',
        header: 'Authorization: Bearer <API_TOKEN>',
        queryTokenAllowed: false,
        note: 'Передавайте API-токен или JWT строго в заголовке Authorization: Bearer <token>; передача токена в query string запрещена.',
      },
      limits: {
        rateLimitMaxRequests: limits.rateLimitMaxRequests,
        rateLimitWindowSeconds: limits.rateLimitWindowSeconds,
        maxFileSizeMb: limits.maxFileSizeMb,
        maxAudioDurationSeconds: limits.maxAudioDurationSeconds,
        taskLeaseTimeoutSeconds: limits.taskLeaseTimeoutSeconds,
        maxTaskAttempts: limits.maxTaskAttempts,
        uploadRetentionHours: limits.uploadRetentionHours,
        supportedAudioFormats: limits.supportedAudioFormats,
      },
      queue: {
        mode: 'fifo',
        storage: 'postgresql',
        autoRetryOnWorkerFailure: true,
        maxAttempts: limits.maxTaskAttempts,
        diarizationUnavailableBehavior:
          'fail-fast (400 DIARIZATION_DISABLED / 503 DIARIZATION_UNAVAILABLE)',
      },
      cluster: {
        onlineWorkers: capabilities.onlineWorkers,
        totalSlots: capabilities.totalSlots,
        availableSlots: capabilities.availableSlots,
        models: capabilities.models,
        defaultModel: capabilities.defaultModel,
        diarizationFeatureEnabled: capabilities.diarizationFeatureEnabled,
        diarizationAvailable: capabilities.diarizationAvailable,
        diarizationReason: capabilities.diarizationReason,
        legacyModelAliases: [...LEGACY_ASR_MODELS],
        punctuationModes: [...PUNCTUATION_MODES],
      },
      endpoints: {
        openapiJson: '/api/docs-json',
        openapiYaml: '/api/docs-yaml',
        swaggerUi: '/api/docs',
        health: '/api/health',
        info: '/api/v1/info',
        submit: '/api/v1/transcription/submit',
        transcribeFile: '/api/v1/transcription/transcribe/file',
        transcribeUrl: '/api/v1/transcription/transcribe/url',
        taskStatus: '/api/v1/transcription/task/{taskId}',
        taskRetry: '/api/v1/transcription/task/{taskId}/retry',
        eventsStream: '/api/v1/transcription/events',
        taskEventsStream: '/api/v1/transcription/task/{taskId}/events',
      },
      integrationNotes: [
        'POST /api/v1/transcription/submit ожидает multipart/form-data в camelCase (audioUrl, punctuationMode, diarizationEnabled), а /transcribe/file и /transcribe/url — в snake_case (audio_url, punctuation_mode, diarization_enabled); включена строгая валидация forbidNonWhitelisted: true.',
        `Предпочитайте SSE (fetch + заголовок Authorization: Bearer на /api/v1/transcription/task/{taskId}/events или /events) вместо частого поллинга, чтобы не упираться в лимит ${limits.rateLimitMaxRequests} req / ${limits.rateLimitWindowSeconds} s.`,
        'Для коротких голосовых 30–60 с достаточно model=v4_rnnt, punctuation_mode=basic, diarization_enabled=false; legacy-алиасы v3_*/v2_* автоматически маппятся на v4_rnnt.',
        'При ответе 429 Too Many Requests выполняйте повторную попытку с экспоненциальным backoff.',
        'Перед отправкой задач с diarization_enabled=true (или diarizationEnabled=true) проверяйте cluster.diarizationAvailable — при недоступности диаризации сервер сразу вернёт 400 DIARIZATION_DISABLED или 503 DIARIZATION_UNAVAILABLE.',
        'Полная машиночитаемая спецификация OpenAPI 3.0 доступна по /api/docs-json и /api/docs-yaml; актуальное состояние кластера и лимитов — в GET /api/v1/info.',
      ],
    };
  }

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
