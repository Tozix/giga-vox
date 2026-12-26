import {
  BadRequestException,
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  Headers,
  Logger,
  Param,
  Post,
  Query,
  Request,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { TaskStatus } from '@prisma/client';
import type { Response } from 'express';
import { createReadStream, statSync } from 'fs';
import { extname } from 'path';
import { FiltersDto } from '../../common/models/filters.dto';
import { GlobalRole } from '../../common/models/global-role.enum';
import { Roles } from '../../core/decorators/roles.decorator';
import { RolesGuard } from '../../core/guards/roles.guard';
import type { AuthenticatedRequest } from '../auth/models/authenticated-request.interface';
import {
  SSE_TASK_EVENT,
  SSE_TASK_UPDATED,
  SSE_WORKERS_UPDATED,
  type SseTaskEventEnvelope,
  type SseTaskUpdatedEnvelope,
  type SseWorkersUpdatedData,
} from './events/task.events';
import { DEFAULT_ASR_MODEL } from './models/asr-models';
import { CreateTaskDto } from './models/create-task.dto';
import {
  DirectTranscribeFileDto,
  DirectTranscribeUrlDto,
} from './models/direct-transcribe.dto';
import { MonitoringSummaryDto } from './models/monitoring-summary.dto';
import { TaskResponseDto } from './models/task-response.dto';
import { TaskStatsResponseDto } from './models/task-stats-response.dto';
import { TasksPaginateDto } from './models/tasks-paginate.dto';
import { TasksService } from './services/tasks.service';
import { AUDIO_EXTENSION_TO_MIME } from './utils/audio-upload';

const SSE_KEEPALIVE_INTERVAL_MS = 15_000;

function writeSseEvent(res: Response, eventName: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function initSseResponse(res: Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

/**
 * Контроллер для управления задачами транскрибации
 */
@ApiTags('Задачи транскрибации')
@ApiBearerAuth()
@Controller('api/v1/transcription')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@UseInterceptors(ClassSerializerInterceptor)
export class TasksController {
  private readonly logger = new Logger(TasksController.name);

  constructor(
    private readonly tasksService: TasksService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Создает новую задачу на транскрибацию аудиофайла или по ссылке.
   */
  @Post('submit')
  @ApiOperation({
    summary: 'Создать задачу на транскрибацию (camelCase)',
    description:
      'Основной эндпоинт для постановки задачи в FIFO-очередь PostgreSQL. ' +
      'Принимает multipart/form-data в **camelCase** (`file` или `audioUrl`, `model`, `punctuationMode`, `diarizationEnabled`, `speakerMode`, `numSpeakers`, `maxSpeakers`). ' +
      'Включена строгая валидация `forbidNonWhitelisted: true` — поля в snake_case будут отклонены (400). ' +
      'Требуется `Authorization: Bearer <API_TOKEN>`.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'Параметры транскрибации (camelCase) и аудиофайл',
    type: CreateTaskDto,
    examples: {
      url_example: {
        summary: 'Пример расшифровки по ссылке (URL)',
        value: {
          audioUrl: 'https://example.com/audio.mp3',
          model: DEFAULT_ASR_MODEL,
          punctuationMode: 'basic',
          diarizationEnabled: false,
        },
      },
      file_example: {
        summary: 'Пример расшифровки загруженного файла',
        value: {
          model: 'v4_ctc',
          punctuationMode: 'basic',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь выполнения',
    type: TaskResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Неверные параметры запроса / неизвестные поля (forbidNonWhitelisted) / неподдерживаемый формат / DIARIZATION_DISABLED',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({ status: 409, description: 'Дубликат активной задачи' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit) — повторите с backoff',
  })
  @ApiResponse({
    status: 503,
    description:
      'DIARIZATION_UNAVAILABLE — нет доступных онлайн-воркеров с поддержкой диаризации',
  })
  @UseInterceptors(FileInterceptor('file'))
  async submitTask(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: CreateTaskDto,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const tokenId = req.user.tokenId;
    const task = await this.tasksService.create(dto, tokenId, file?.path);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Загрузка файла для транскрибации (обратная совместимость, snake_case)
   */
  @Post('transcribe/file')
  @ApiOperation({
    summary: 'Транскрибация файла (snake_case)',
    description:
      'Аналог `/submit` с параметрами строго в **snake_case** (`file`, `model`, `punctuation_mode`, `diarization_enabled`, `speaker_mode`, `num_speakers`, `max_speakers`) через `multipart/form-data`. ' +
      'Включена строгая валидация `forbidNonWhitelisted: true` — camelCase-поля отклоняются (400).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'Аудиофайл и параметры транскрибации (snake_case)',
    type: DirectTranscribeFileDto,
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь',
    type: TaskResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Неверные параметры, отсутствует файл, неподдерживаемый формат или DIARIZATION_DISABLED',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({ status: 409, description: 'Дубликат активной задачи' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit) — повторите с backoff',
  })
  @ApiResponse({
    status: 503,
    description:
      'DIARIZATION_UNAVAILABLE — нет доступных онлайн-воркеров с поддержкой диаризации',
  })
  @UseInterceptors(FileInterceptor('file'))
  async transcribeFileDirect(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: DirectTranscribeFileDto,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    if (!file) {
      throw new BadRequestException('Аудиофайл обязателен');
    }

    const tokenId = req.user.tokenId;
    const taskDto: CreateTaskDto = {
      model: dto.model,
      punctuationMode: dto.punctuation_mode || 'basic',
      diarizationEnabled: dto.diarization_enabled ?? false,
      speakerMode: dto.speaker_mode || 'fixed_2',
      numSpeakers: dto.num_speakers,
      maxSpeakers: dto.max_speakers,
    };
    const task = await this.tasksService.create(taskDto, tokenId, file.path);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Транскрибация по URL (обратная совместимость, snake_case)
   */
  @Post('transcribe/url')
  @ApiOperation({
    summary: 'Транскрибация по URL (snake_case)',
    description:
      'Создание задачи транскрибации по прямой HTTP/HTTPS ссылке (`application/json`) с полями строго в **snake_case** (`audio_url`, `model`, `punctuation_mode`, `diarization_enabled`, `speaker_mode`, `num_speakers`, `max_speakers`). ' +
      'Включена строгая валидация `forbidNonWhitelisted: true` — camelCase-поля отклоняются (400).',
  })
  @ApiBody({
    description: 'URL аудиофайла и параметры (snake_case)',
    type: DirectTranscribeUrlDto,
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь',
    type: TaskResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Неверные параметры запроса / неизвестные поля (forbidNonWhitelisted) / DIARIZATION_DISABLED',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({ status: 409, description: 'Дубликат активной задачи' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit) — повторите с backoff',
  })
  @ApiResponse({
    status: 503,
    description:
      'DIARIZATION_UNAVAILABLE — нет доступных онлайн-воркеров с поддержкой диаризации',
  })
  async transcribeUrlDirect(
    @Body() dto: DirectTranscribeUrlDto,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const tokenId = req.user.tokenId;
    const taskDto: CreateTaskDto = {
      audioUrl: dto.audio_url,
      model: dto.model,
      punctuationMode: dto.punctuation_mode || 'basic',
      diarizationEnabled: dto.diarization_enabled ?? false,
      speakerMode: dto.speaker_mode || 'fixed_2',
      numSpeakers: dto.num_speakers,
      maxSpeakers: dto.max_speakers,
    };
    const task = await this.tasksService.create(taskDto, tokenId);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * SSE-поток событий кластера (задачи текущего пользователя/админа и состояние воркеров).
   * Авторизация строго через Authorization: Bearer <JWT>.
   */
  @Get('events')
  @ApiOperation({
    summary: 'SSE-поток событий кластера',
    description:
      'Поток Server-Sent Events (`text/event-stream`, `X-Accel-Buffering: no`, keepalive каждые 15 с). ' +
      'События: `task.updated` (изменение статуса/прогресса задачи), `task.event` (аудит-события жизненного цикла), `workers.updated` (слоты и воркеры кластера). ' +
      'Авторизация строго через заголовок `Authorization: Bearer <token>` (используйте fetch-стриминг; query-токены запрещены). Для API-токенов события фильтруются по `tokenId`.',
  })
  @ApiResponse({
    status: 200,
    description:
      'text/event-stream поток событий (`task.updated`, `task.event`, `workers.updated`)',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit)',
  })
  streamClusterEvents(
    @Request() req: AuthenticatedRequest,
    @Res() res: Response,
  ): void {
    const userTokenId = req.user.tokenId;
    initSseResponse(res);

    const onTaskUpdated = (envelope: SseTaskUpdatedEnvelope): void => {
      if (userTokenId !== null && envelope.tokenId !== userTokenId) {
        return;
      }
      writeSseEvent(res, 'task.updated', envelope.data);
    };

    const onTaskEvent = (envelope: SseTaskEventEnvelope): void => {
      if (userTokenId !== null && envelope.tokenId !== userTokenId) {
        return;
      }
      writeSseEvent(res, 'task.event', envelope.data);
    };

    const onWorkersUpdated = (data: SseWorkersUpdatedData): void => {
      writeSseEvent(res, 'workers.updated', data);
    };

    this.eventEmitter.on(SSE_TASK_UPDATED, onTaskUpdated);
    this.eventEmitter.on(SSE_TASK_EVENT, onTaskEvent);
    this.eventEmitter.on(SSE_WORKERS_UPDATED, onWorkersUpdated);

    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);

    const cleanup = (): void => {
      clearInterval(keepaliveTimer);
      this.eventEmitter.off(SSE_TASK_UPDATED, onTaskUpdated);
      this.eventEmitter.off(SSE_TASK_EVENT, onTaskEvent);
      this.eventEmitter.off(SSE_WORKERS_UPDATED, onWorkersUpdated);
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  /**
   * SSE-поток событий конкретной задачи (автоматически закрывается после COMPLETED/FAILED).
   */
  @Get('task/:taskId/events')
  @ApiOperation({
    summary: 'SSE-поток событий конкретной задачи',
    description:
      'Подписка на `task.updated` и `task.event` для одной задачи (`text/event-stream`, keepalive каждые 15 с). ' +
      'Сразу после подключения отправляет актуальный снимок `task.updated` и автоматически закрывает соединение после перехода в `COMPLETED` или `FAILED`. ' +
      'Авторизация строго через заголовок `Authorization: Bearer <token>`.',
  })
  @ApiResponse({
    status: 200,
    description:
      'text/event-stream поток событий задачи (`task.updated`, `task.event`)',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({ status: 403, description: 'Нет доступа к задаче' })
  @ApiResponse({ status: 404, description: 'Задача не найдена' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit)',
  })
  async streamTaskEvents(
    @Param('taskId') taskId: string,
    @Request() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const task = await this.tasksService.findOne(taskId, req.user.tokenId);
    initSseResponse(res);

    writeSseEvent(res, 'task.updated', {
      taskId: task.taskId,
      status: task.status,
      progressPct: task.progressPct ?? null,
      lastStage: task.lastStage ?? null,
      assignedNodeId: task.assignedNodeId ?? null,
      durationSeconds: task.durationSeconds ?? null,
      errorMessage: task.errorMessage ?? null,
      updatedAt: (
        task.completedAt ??
        task.lastHeartbeatAt ??
        task.startedAt ??
        task.createdAt
      ).toISOString(),
    });

    if (
      task.status === TaskStatus.COMPLETED ||
      task.status === TaskStatus.FAILED
    ) {
      res.end();
      return;
    }

    let cleanedUp = false;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = (): void => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      this.eventEmitter.off(SSE_TASK_UPDATED, onTaskUpdated);
      this.eventEmitter.off(SSE_TASK_EVENT, onTaskEvent);
    };

    const onTaskUpdated = (envelope: SseTaskUpdatedEnvelope): void => {
      if (envelope.data.taskId !== taskId) {
        return;
      }
      writeSseEvent(res, 'task.updated', envelope.data);
      if (
        envelope.data.status === TaskStatus.COMPLETED ||
        envelope.data.status === TaskStatus.FAILED
      ) {
        cleanup();
        if (!res.writableEnded) {
          res.end();
        }
      }
    };

    const onTaskEvent = (envelope: SseTaskEventEnvelope): void => {
      if (envelope.data.taskId !== taskId) {
        return;
      }
      writeSseEvent(res, 'task.event', envelope.data);
    };

    this.eventEmitter.on(SSE_TASK_UPDATED, onTaskUpdated);
    this.eventEmitter.on(SSE_TASK_EVENT, onTaskEvent);

    keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);

    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  /**
   * Повторный запуск завершившейся с ошибкой задачи.
   */
  @Post('task/:taskId/retry')
  @ApiOperation({
    summary: 'Повторно запустить задачу со статусом FAILED',
    description:
      'Сбрасывает задачу из FAILED в PENDING при наличии audioUrl или локального файла на диске.',
  })
  @ApiResponse({
    status: 201,
    description: 'Задача возвращена в очередь PENDING',
    type: TaskResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Задача не в статусе FAILED или аудиофайл недоступен',
  })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({ status: 403, description: 'Нет доступа к задаче' })
  @ApiResponse({ status: 404, description: 'Задача не найдена' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit)',
  })
  async retryTask(
    @Param('taskId') taskId: string,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const task = await this.tasksService.retryTask(taskId, req.user.tokenId);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Стрим локального аудиофайла задачи (если он ещё не удалён с диска).
   */
  @Get('task/:taskId/audio')
  @ApiOperation({
    summary: 'Воспроизвести/скачать аудиофайл задачи',
    description:
      'Отдаёт локальный аудиофайл задачи с поддержкой HTTP Range, проверкой владения и защитой от path traversal.',
  })
  @ApiResponse({ status: 200, description: 'Аудиопоток' })
  @ApiResponse({ status: 206, description: 'Частичный аудиопоток (Range)' })
  @ApiResponse({ status: 403, description: 'Нет доступа к задаче' })
  @ApiResponse({ status: 404, description: 'Задача или файл не найдены' })
  async streamTaskAudio(
    @Param('taskId') taskId: string,
    @Request() req: AuthenticatedRequest,
    @Headers('range') rangeHeader: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const filePath = await this.tasksService.getTaskAudioFilePath(
      taskId,
      req.user.tokenId,
    );
    const stat = statSync(filePath);
    const ext = extname(filePath).toLowerCase();
    const contentType =
      AUDIO_EXTENSION_TO_MIME[ext] ?? 'application/octet-stream';

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2]
          ? Math.min(parseInt(match[2], 10), stat.size - 1)
          : stat.size - 1;
        if (start >= 0 && start <= end && end < stat.size) {
          res.status(206);
          res.set({
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          });
          this.pipeFileStreamSafely(
            createReadStream(filePath, { start, end }),
            filePath,
            res,
          );
          return;
        }
      }
    }

    res.status(200);
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'Accept-Ranges': 'bytes',
    });
    this.pipeFileStreamSafely(createReadStream(filePath), filePath, res);
  }

  private pipeFileStreamSafely(
    fileStream: ReturnType<typeof createReadStream>,
    filePath: string,
    res: Response,
  ): void {
    fileStream.on('error', (err: NodeJS.ErrnoException) => {
      this.logger.warn(`Ошибка чтения аудиофайла ${filePath}: ${err.message}`);
      if (!res.headersSent) {
        const status = err.code === 'ENOENT' ? 404 : 500;
        res.status(status).json({
          statusCode: status,
          message:
            err.code === 'ENOENT'
              ? 'Аудиофайл уже удалён с диска'
              : 'Ошибка чтения аудиофайла',
        });
      } else {
        res.destroy();
      }
    });
    res.on('close', () => {
      if (!fileStream.destroyed) {
        fileStream.destroy();
      }
    });
    fileStream.pipe(res);
  }

  /**
   * Получает детальную информацию о конкретной задаче
   */
  @Get('task/:taskId')
  @ApiOperation({
    summary: 'Получить детали задачи',
    description:
      'Возвращает текущее состояние (статус, прогресс в процентах, события, ошибки), ' +
      'а также итоговый текст `transcriptText` по переданному taskId.',
  })
  @ApiResponse({
    status: 200,
    description: 'Детальная информация о задаче с историей событий',
    type: TaskResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Нет доступа к задаче' })
  @ApiResponse({ status: 404, description: 'Задача с таким ID не найдена' })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  @ApiResponse({
    status: 429,
    description: 'Превышен лимит запросов (rate limit)',
  })
  async getTask(
    @Param('taskId') taskId: string,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const task = await this.tasksService.findOne(taskId, req.user.tokenId);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Возвращает пагинированную историю задач текущего пользователя
   */
  @Get('history')
  @ApiOperation({
    summary: 'История задач профиля',
    description:
      'Возвращает список всех задач, запущенных текущим пользователем/токеном, с пагинацией.',
  })
  @ApiResponse({
    status: 200,
    description: 'Пагинированный список задач текущего пользователя',
    type: TasksPaginateDto,
  })
  async getHistory(
    @Request() req: AuthenticatedRequest,
    @Query() filters: FiltersDto,
  ): Promise<TasksPaginateDto> {
    const tokenId = req.user.tokenId;
    const { tasks, total } = await this.tasksService.getTasksByToken(
      tokenId,
      filters,
    );
    return {
      data: tasks.map((t) => Object.assign(new TaskResponseDto(), t)),
      total,
    };
  }

  /**
   * Получает статистику по задачам (для админа — все, для API-токена — только свои)
   */
  @Get('stats')
  @ApiOperation({
    summary: 'Общая статистика (для дашборда)',
    description:
      'Возвращает сводные данные по статусам задач: total, pending, processing, completed, failed. ' +
      'Для API-токена возвращается статистика только по его задачам, для администратора — по всему кластеру.',
  })
  @ApiResponse({
    status: 200,
    description: 'Общее количество задач по различным статусам',
    type: TaskStatsResponseDto,
  })
  async getStats(
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskStatsResponseDto> {
    const stats = await this.tasksService.getStatistics(req.user.tokenId);
    return Object.assign(new TaskStatsResponseDto(), stats);
  }

  /**
   * Легковесный эндпоинт для мониторинга: только активные задачи + статистика (только администратор)
   */
  @Get('monitoring')
  @Roles(GlobalRole.ADMIN)
  @ApiOperation({
    summary: 'Сводка для мониторинга (администратор)',
    description:
      'Возвращает активные задачи (PENDING + PROCESSING) и агрегированную статистику по статусам. Требует GlobalRole.ADMIN.',
  })
  @ApiResponse({
    status: 200,
    description: 'Активные задачи и статистика',
    type: MonitoringSummaryDto,
  })
  @ApiResponse({ status: 403, description: 'Недостаточно прав' })
  async getMonitoringSummary(): Promise<MonitoringSummaryDto> {
    return this.tasksService.getMonitoringSummary();
  }

  /**
   * Получить все задачи для мониторинга (только для администраторов)
   */
  @Get('all')
  @Roles(GlobalRole.ADMIN)
  @ApiOperation({
    summary: 'Все задачи для мониторинга (администратор)',
    description:
      'Возвращает все задачи в системе с пагинацией без фильтра по токену. Требует GlobalRole.ADMIN.',
  })
  @ApiResponse({
    status: 200,
    description: 'Список всех задач',
    type: TasksPaginateDto,
  })
  @ApiResponse({ status: 403, description: 'Недостаточно прав' })
  async getAllTasks(@Query() filters: FiltersDto): Promise<TasksPaginateDto> {
    const { tasks, total } =
      await this.tasksService.getAllTasksForMonitoring(filters);
    return {
      data: tasks.map((t) => Object.assign(new TaskResponseDto(), t)),
      total,
    };
  }
}
