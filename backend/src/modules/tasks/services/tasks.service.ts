import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  TaskEventType,
  TaskStatus,
  type Prisma,
  type TaskEvent,
  type TranscriptionTask,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { FiltersDto } from '../../../common/models/filters.dto';
import { UPLOAD_RETENTION_HOURS } from '../../../core/config/server-limits';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { isPathInsideDir } from '../../../core/utils/crypto.util';
import { TokensService } from '../../tokens/services/tokens.service';
import { WorkersService } from '../../workers/services/workers.service';
import {
  SSE_TASK_EVENT,
  SSE_TASK_UPDATED,
  TASK_CREATED,
  type SseTaskEventEnvelope,
  type SseTaskUpdatedEnvelope,
} from '../events/task.events';
import { CreateTaskDto } from '../models/create-task.dto';
import type { MonitoringSummaryDto } from '../models/monitoring-summary.dto';

export interface TaskExtendedResult {
  segments?: unknown[];
  [key: string]: unknown;
}

export interface TaskCompletionPayload {
  task_id?: string;
  transcript_text?: string;
  text_length?: number;
  processing_time?: number;
  duration_seconds?: number;
  extended_result?: TaskExtendedResult;
}

export interface RecordTaskEventOptions {
  fromNode?: string | null;
  toNode?: string | null;
  reason?: string | null;
  tokenId?: string | null;
}

export interface TaskWithEvents extends TranscriptionTask {
  events: TaskEvent[];
}

export interface MonitoringTaskRow {
  id: string;
  taskId: string;
  status: TaskStatus;
  filePath: string | null;
  audioUrl: string | null;
  fileSize: number | null;
  durationSeconds: number | null;
  textLength: number | null;
  processingTime: number | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  assignedNodeId: string | null;
  leaseExpiresAt: Date | null;
  lastHeartbeatAt: Date | null;
  attempt: number;
  maxAttempts: number;
  progressPct: number | null;
  lastStage: string | null;
  executionSource: string | null;
  errorMessage: string | null;
  tokenName: string | null;
}

export interface TaskStatsSummary {
  total: number;
  completed: number;
  failed: number;
  pending: number;
  processing: number;
}

const ORPHAN_UPLOAD_MAX_AGE_MS = UPLOAD_RETENTION_HOURS * 60 * 60 * 1000;

/**
 * Сервис для управления задачами транскрибации
 */
@Injectable()
export class TasksService implements OnModuleInit {
  private readonly logger = new Logger(TasksService.name);
  private monitoringCache: {
    data: MonitoringSummaryDto;
    expiresAt: number;
  } | null = null;
  private static readonly MONITORING_CACHE_TTL_MS = 2000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokensService: TokensService,
    private readonly eventEmitter: EventEmitter2,
    private readonly config: ConfigService,
    @Inject(forwardRef(() => WorkersService))
    private readonly workersService: WorkersService,
  ) {}

  onModuleInit(): void {
    void this.cleanupOrphanUploads();
  }

  getUploadDir(): string {
    return (
      this.config.get<string>('app.uploadDir') ||
      this.config.get<string>('UPLOAD_DIR') ||
      './uploads'
    );
  }

  private async safeUnlink(filePath?: string | null): Promise<void> {
    if (!filePath) {
      return;
    }
    try {
      await fs.unlink(filePath);
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        this.logger.error(`Ошибка при удалении файла ${filePath}`, err.stack);
      }
    }
  }

  /**
   * Записывает событие TaskEvent в БД и публикует SSE-событие task.event.
   */
  async recordTaskEvent(
    taskId: string,
    eventType: TaskEventType,
    options: RecordTaskEventOptions = {},
  ): Promise<TaskEvent | null> {
    try {
      const event = await this.prisma.taskEvent.create({
        data: {
          taskId,
          eventType,
          fromNode: options.fromNode ?? null,
          toNode: options.toNode ?? null,
          reason: options.reason ?? null,
        },
      });

      const envelope: SseTaskEventEnvelope = {
        tokenId: options.tokenId ?? null,
        data: {
          taskId: event.taskId,
          eventType: event.eventType,
          fromNode: event.fromNode,
          toNode: event.toNode,
          reason: event.reason,
          createdAt: event.createdAt.toISOString(),
        },
      };
      this.eventEmitter.emit(SSE_TASK_EVENT, envelope);
      return event;
    } catch (error: unknown) {
      this.logger.warn(
        `Не удалось записать TaskEvent(${eventType}) для ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Публикует SSE-событие task.updated.
   */
  emitTaskUpdated(
    task: Pick<
      TranscriptionTask,
      | 'taskId'
      | 'tokenId'
      | 'status'
      | 'progressPct'
      | 'lastStage'
      | 'assignedNodeId'
      | 'durationSeconds'
      | 'errorMessage'
    >,
  ): void {
    const envelope: SseTaskUpdatedEnvelope = {
      tokenId: task.tokenId ?? null,
      data: {
        taskId: task.taskId,
        status: task.status,
        progressPct: task.progressPct ?? null,
        lastStage: task.lastStage ?? null,
        assignedNodeId: task.assignedNodeId ?? null,
        durationSeconds: task.durationSeconds ?? null,
        errorMessage: task.errorMessage ?? null,
        updatedAt: new Date().toISOString(),
      },
    };
    this.eventEmitter.emit(SSE_TASK_UPDATED, envelope);
  }

  /**
   * Проверяет доступность диаризации перед постановкой задачи в очередь.
   */
  private async assertDiarizationAllowed(filePath?: string): Promise<void> {
    const caps = await this.workersService.getClusterCapabilities();
    if (!caps.diarizationFeatureEnabled) {
      await this.safeUnlink(filePath);
      throw new BadRequestException({
        code: 'DIARIZATION_DISABLED',
        message:
          'Диаризация отключена в конфигурации сервера (DIARIZATION_FEATURE_ENABLED=false)',
      });
    }
    if (!caps.diarizationAvailable) {
      await this.safeUnlink(filePath);
      throw new ServiceUnavailableException({
        code: 'DIARIZATION_UNAVAILABLE',
        message:
          'Нет доступных онлайн-воркеров с поддержкой диаризации в кластере',
      });
    }
  }

  /**
   * Создает новую задачу на транскрибацию
   */
  async create(
    dto: CreateTaskDto,
    tokenId: string | number | null | undefined,
    filePath?: string,
  ): Promise<TranscriptionTask> {
    if (!dto.audioUrl && !filePath) {
      throw new BadRequestException(
        'Необходимо передать аудиофайл (file) или ссылку (audioUrl)',
      );
    }

    if (dto.diarizationEnabled === true) {
      await this.assertDiarizationAllowed(filePath);
    }

    const taskId = randomUUID();
    this.logger.log(
      `Создание задачи: ${taskId}, audioUrl=${dto.audioUrl || '-'}, filePath=${filePath || '-'}`,
    );

    if (dto.audioUrl || filePath) {
      const recentWindow = new Date(Date.now() - 60000);
      const statusFilter = { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] };
      let duplicateTaskId: string | null = null;

      if (dto.audioUrl) {
        const existing = await this.prisma.transcriptionTask.findFirst({
          where: {
            audioUrl: dto.audioUrl,
            status: statusFilter,
            createdAt: { gt: recentWindow },
          },
        });
        if (existing) duplicateTaskId = existing.taskId;
      }

      if (!duplicateTaskId && filePath) {
        const existing = await this.prisma.transcriptionTask.findFirst({
          where: {
            filePath,
            status: statusFilter,
            createdAt: { gt: recentWindow },
          },
        });
        if (existing) duplicateTaskId = existing.taskId;
      }

      if (duplicateTaskId) {
        this.logger.warn(
          `Дубликат отклонён: задача ${duplicateTaskId} уже в очереди/обработке`,
        );
        await this.safeUnlink(filePath);
        throw new ConflictException(
          `Задача с таким файлом уже выполняется: ${duplicateTaskId}`,
        );
      }
    }

    let resolvedTokenId: string | null = null;
    if (tokenId != null && tokenId !== '') {
      const idStr = String(tokenId);
      const token = await this.prisma.token.findUnique({
        where: { id: idStr },
      });
      if (token) {
        resolvedTokenId = idStr;
      } else {
        this.logger.warn(
          `Передан tokenId "${idStr}", но токен с таким id не найден. Задача создаётся без привязки к токену.`,
        );
      }
    }

    let fileSize: number | undefined;
    if (filePath) {
      try {
        const stats = await fs.stat(filePath);
        fileSize = stats.size;
      } catch {
        // Игнорируем, если файл недоступен в unit-тестах
      }
    }

    try {
      const task = await this.prisma.transcriptionTask.create({
        data: {
          taskId,
          tokenId: resolvedTokenId,
          status: TaskStatus.PENDING,
          audioUrl: dto.audioUrl,
          filePath,
          fileSize,
          taskParams: dto as unknown as Prisma.InputJsonValue,
        },
      });

      this.monitoringCache = null;
      await this.recordTaskEvent(task.taskId, TaskEventType.CREATED, {
        tokenId: task.tokenId,
      });
      this.emitTaskUpdated(task);
      this.eventEmitter.emit(TASK_CREATED, { taskId: task.taskId });
      return task;
    } catch (error) {
      await this.safeUnlink(filePath);
      throw error;
    }
  }

  /**
   * Повторный запуск задачи со статусом FAILED.
   */
  async retryTask(
    taskId: string,
    userTokenId: string | null,
  ): Promise<TaskWithEvents> {
    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
    });

    if (!task) {
      throw new NotFoundException(`Задача ${taskId} не найдена`);
    }

    if (userTokenId !== null && task.tokenId !== userTokenId) {
      throw new ForbiddenException('Нет доступа к данной задаче');
    }

    if (task.status !== TaskStatus.FAILED) {
      throw new BadRequestException(
        `Повторный запуск доступен только для задач со статусом FAILED (текущий статус: ${task.status})`,
      );
    }

    const hasAudioUrl = Boolean(task.audioUrl);
    const hasLocalFile =
      Boolean(task.filePath) &&
      isPathInsideDir(task.filePath as string, this.getUploadDir()) &&
      existsSync(path.resolve(task.filePath as string));

    if (!hasAudioUrl && !hasLocalFile) {
      throw new BadRequestException(
        'Исходный аудиофайл уже удалён и ссылка audioUrl отсутствует — повторный запуск невозможен',
      );
    }

    const params =
      task.taskParams &&
      typeof task.taskParams === 'object' &&
      !Array.isArray(task.taskParams)
        ? (task.taskParams as { diarizationEnabled?: boolean })
        : {};
    if (params.diarizationEnabled === true) {
      await this.assertDiarizationAllowed();
    }

    const nextAttempt = task.attempt + 1;
    const nextMaxAttempts = Math.max(task.maxAttempts, nextAttempt + 1);

    const updated = await this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status: TaskStatus.PENDING,
        errorMessage: null,
        progressPct: 0,
        lastStage: null,
        assignedNodeId: null,
        startedAt: null,
        completedAt: null,
        leaseExpiresAt: null,
        attempt: nextAttempt,
        maxAttempts: nextMaxAttempts,
      },
      include: {
        events: { orderBy: { createdAt: 'asc' } },
      },
    });

    this.monitoringCache = null;
    await this.recordTaskEvent(taskId, TaskEventType.REASSIGNED, {
      reason: 'Manual retry requested',
      tokenId: updated.tokenId,
    });
    this.emitTaskUpdated(updated);
    this.eventEmitter.emit(TASK_CREATED, { taskId: updated.taskId });

    return updated;
  }

  /**
   * Возвращает проверенный путь к аудиофайлу задачи на диске с проверкой владения и path-traversal.
   */
  async getTaskAudioFilePath(
    taskId: string,
    userTokenId: string | null,
  ): Promise<string> {
    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      select: { taskId: true, tokenId: true, filePath: true },
    });

    if (!task) {
      throw new NotFoundException(`Задача ${taskId} не найдена`);
    }

    if (userTokenId !== null && task.tokenId !== userTokenId) {
      throw new ForbiddenException('Нет доступа к аудиофайлу данной задачи');
    }

    if (!task.filePath) {
      throw new NotFoundException('Локальный аудиофайл для задачи отсутствует');
    }

    if (!isPathInsideDir(task.filePath, this.getUploadDir())) {
      throw new ForbiddenException('Некорректный путь к файлу');
    }

    const resolvedPath = path.resolve(task.filePath);
    if (!existsSync(resolvedPath)) {
      throw new NotFoundException('Аудиофайл уже удалён с диска');
    }

    return resolvedPath;
  }

  /**
   * Очищает осиротевшие файлы в UPLOAD_DIR (старше 24 часов, не привязанные к PENDING/PROCESSING).
   */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupOrphanUploads(): Promise<number> {
    const uploadDir = path.resolve(this.getUploadDir());
    let entries: string[];
    try {
      entries = await fs.readdir(uploadDir);
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        this.logger.warn(
          `Не удалось прочитать каталог загрузок ${uploadDir}: ${err.message}`,
        );
      }
      return 0;
    }

    if (entries.length === 0) {
      return 0;
    }

    const activeTasks = await this.prisma.transcriptionTask.findMany({
      where: {
        status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
        filePath: { not: null },
      },
      select: { filePath: true },
    });

    const activePaths = new Set<string>(
      activeTasks
        .map((t) => (t.filePath ? path.resolve(t.filePath) : null))
        .filter((p): p is string => p !== null),
    );

    const now = Date.now();
    let removedCount = 0;

    for (const entry of entries) {
      if (entry === '.gitkeep') {
        continue;
      }
      const fullPath = path.join(uploadDir, entry);
      if (activePaths.has(fullPath)) {
        continue;
      }
      try {
        const stats = await fs.stat(fullPath);
        if (!stats.isFile()) {
          continue;
        }
        if (now - stats.mtimeMs > ORPHAN_UPLOAD_MAX_AGE_MS) {
          await fs.unlink(fullPath);
          removedCount += 1;
        }
      } catch (error: unknown) {
        const err = error as NodeJS.ErrnoException;
        if (err.code !== 'ENOENT') {
          this.logger.warn(
            `Не удалось очистить осиротевший файл ${fullPath}: ${err.message}`,
          );
        }
      }
    }

    if (removedCount > 0) {
      this.logger.log(
        `Очищено осиротевших файлов в ${uploadDir}: ${removedCount}`,
      );
    }
    return removedCount;
  }

  /**
   * Возвращает задачу в PENDING для повторной раздачи. Вызывается при отключении воркера.
   */
  async resetTasksAssignedToNode(nodeId: string): Promise<{ count: number }> {
    const affected = await this.prisma.transcriptionTask.findMany({
      where: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: nodeId,
      },
    });

    if (affected.length === 0) {
      return { count: 0 };
    }

    const taskIds = affected.map((t) => t.taskId);
    const result = await this.prisma.transcriptionTask.updateMany({
      where: {
        taskId: { in: taskIds },
        status: TaskStatus.PROCESSING,
        assignedNodeId: nodeId,
      },
      data: {
        status: TaskStatus.PENDING,
        assignedNodeId: null,
        leaseExpiresAt: null,
      },
    });

    if (result.count > 0) {
      this.monitoringCache = null;
      this.logger.log(
        `Задачи, назначенные отключённому воркеру ${nodeId}, возвращены в PENDING: ${result.count}`,
      );
      for (const task of affected) {
        await this.recordTaskEvent(task.taskId, TaskEventType.REASSIGNED, {
          fromNode: nodeId,
          reason: `Worker ${nodeId} disconnected`,
          tokenId: task.tokenId,
        });
        this.emitTaskUpdated({
          ...task,
          status: TaskStatus.PENDING,
          assignedNodeId: null,
        });
      }
    }
    return result;
  }

  /**
   * Возвращает в PENDING задачи, назначенные нодам, которых нет в списке подключённых.
   */
  async resetTasksAssignedToDisconnectedNodes(
    connectedNodeIds: string[],
  ): Promise<{ count: number }> {
    const connectedSet = new Set(connectedNodeIds);
    const stuck = await this.prisma.transcriptionTask.findMany({
      where: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: { not: null },
      },
    });
    const toReset = stuck.filter(
      (t) => t.assignedNodeId && !connectedSet.has(t.assignedNodeId),
    );
    if (toReset.length === 0) return { count: 0 };
    const taskIds = toReset.map((t) => t.taskId);
    await this.prisma.transcriptionTask.updateMany({
      where: { taskId: { in: taskIds } },
      data: {
        status: TaskStatus.PENDING,
        assignedNodeId: null,
        leaseExpiresAt: null,
      },
    });

    this.monitoringCache = null;
    for (const task of toReset) {
      await this.recordTaskEvent(task.taskId, TaskEventType.REASSIGNED, {
        fromNode: task.assignedNodeId,
        reason: 'Assigned node is disconnected',
        tokenId: task.tokenId,
      });
      this.emitTaskUpdated({
        ...task,
        status: TaskStatus.PENDING,
        assignedNodeId: null,
      });
    }

    this.logger.log(
      `Задачи, назначенные отключённым нодам, возвращены в PENDING: ${toReset.length}`,
    );
    return { count: toReset.length };
  }

  /**
   * Сбрасывает в PENDING задачи, которые «зависли» при старте бэкенда.
   */
  async recoverStuckTasks(onlineNodeIds: string[]): Promise<{ count: number }> {
    const onlineSet = new Set(onlineNodeIds);
    const stuck = await this.prisma.transcriptionTask.findMany({
      where: {
        status: { in: [TaskStatus.PROCESSING, TaskStatus.PENDING] },
        assignedNodeId: { not: null },
      },
      select: { taskId: true, assignedNodeId: true, status: true },
    });

    const toReset = stuck.filter(
      (t) => t.assignedNodeId && !onlineSet.has(t.assignedNodeId),
    );

    if (toReset.length === 0) return { count: 0 };

    const taskIds = toReset.map((t) => t.taskId);
    await this.prisma.transcriptionTask.updateMany({
      where: { taskId: { in: taskIds } },
      data: {
        status: TaskStatus.PENDING,
        assignedNodeId: null,
        leaseExpiresAt: null,
      },
    });

    this.logger.log(
      `Восстановлено зависших задач: ${toReset.length} (ноды были оффлайн при запуске)`,
    );
    return { count: toReset.length };
  }

  /**
   * Возвращает статус и назначенного исполнителя задачи по taskId (для идемпотентности).
   */
  async getTaskStatus(
    taskId: string,
  ): Promise<{ status: TaskStatus; assignedNodeId: string | null } | null> {
    return this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      select: { status: true, assignedNodeId: true },
    });
  }

  /**
   * Находит информацию о задаче по её уникальному идентификатору (без исключения)
   */
  async findByTaskId(taskId: string): Promise<{
    taskId: string;
    filePath: string | null;
    status: TaskStatus;
  } | null> {
    return this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      select: { taskId: true, filePath: true, status: true },
    });
  }

  /**
   * Находит информацию о задаче по её уникальному идентификатору с проверкой владения.
   */
  async findOne(
    taskId: string,
    userTokenId?: string | null,
  ): Promise<TaskWithEvents> {
    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    if (!task) {
      throw new NotFoundException(`Задача ${taskId} не найдена`);
    }
    if (
      userTokenId !== undefined &&
      userTokenId !== null &&
      task.tokenId !== userTokenId
    ) {
      throw new ForbiddenException('Нет доступа к данной задаче');
    }
    return task;
  }

  /**
   * Обновляет текущий статус задачи и дополнительные данные
   */
  async updateStatus(
    taskId: string,
    status: TaskStatus,
    data: Prisma.TranscriptionTaskUpdateInput = {},
  ): Promise<TranscriptionTask> {
    return this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status,
        ...data,
      },
    });
  }

  async getTasksByToken(
    tokenId: string | null,
    filters: FiltersDto,
  ): Promise<{ tasks: TranscriptionTask[]; total: number }> {
    const { page = 1, limit = 50, search, status } = filters;
    const skip = (page - 1) * limit;
    const validStatuses = Object.values(TaskStatus);
    const statusList: TaskStatus[] =
      status
        ?.trim()
        ?.split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is TaskStatus =>
          validStatuses.includes(s as TaskStatus),
        ) ?? [];
    const where: Prisma.TranscriptionTaskWhereInput = {
      ...(tokenId !== null ? { tokenId } : {}),
      ...(search
        ? {
            OR: [
              { taskId: { contains: search, mode: 'insensitive' as const } },
              {
                transcriptText: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
            ],
          }
        : {}),
      ...(statusList.length > 0 ? { status: { in: statusList } } : {}),
    };
    const [tasks, total] = await Promise.all([
      this.prisma.transcriptionTask.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.transcriptionTask.count({ where }),
    ]);
    return { tasks, total };
  }

  /**
   * Собирает агрегированную статистику по статусам задач (с фильтрацией по tokenId для API-токенов)
   */
  async getStatistics(
    tokenId: string | null = null,
  ): Promise<TaskStatsSummary> {
    const groups = await this.prisma.transcriptionTask.groupBy({
      by: ['status'],
      ...(tokenId !== null ? { where: { tokenId } } : {}),
      _count: true,
    });
    const result: TaskStatsSummary = {
      total: 0,
      completed: 0,
      failed: 0,
      pending: 0,
      processing: 0,
    };
    for (const g of groups) {
      const count = g._count;
      result.total += count;
      if (g.status === TaskStatus.COMPLETED) result.completed = count;
      else if (g.status === TaskStatus.FAILED) result.failed = count;
      else if (g.status === TaskStatus.PENDING) result.pending = count;
      else if (g.status === TaskStatus.PROCESSING) result.processing = count;
    }
    return result;
  }

  async getMonitoringSummary(): Promise<MonitoringSummaryDto> {
    const now = Date.now();
    if (this.monitoringCache && this.monitoringCache.expiresAt > now) {
      return this.monitoringCache.data;
    }

    const activeWhere = {
      status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
    };

    const [activeTasks, groups] = await Promise.all([
      this.prisma.transcriptionTask.findMany({
        where: activeWhere,
        orderBy: { createdAt: 'desc' },
        select: {
          taskId: true,
          status: true,
          createdAt: true,
          startedAt: true,
          assignedNodeId: true,
          progressPct: true,
          lastStage: true,
          audioUrl: true,
          filePath: true,
          fileSize: true,
          durationSeconds: true,
          errorMessage: true,
          token: {
            select: { name: true },
          },
        },
      }),
      this.prisma.transcriptionTask.groupBy({
        by: ['status'],
        _count: true,
      }),
    ]);

    const stats = {
      total: 0,
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
    };
    for (const g of groups) {
      const count = g._count;
      stats.total += count;
      if (g.status === TaskStatus.COMPLETED) stats.completed = count;
      else if (g.status === TaskStatus.FAILED) stats.failed = count;
      else if (g.status === TaskStatus.PENDING) stats.pending = count;
      else if (g.status === TaskStatus.PROCESSING) stats.processing = count;
    }

    const tasksWithTokenName = activeTasks.map((t) => ({
      taskId: t.taskId,
      status: t.status,
      createdAt: t.createdAt,
      startedAt: t.startedAt ?? undefined,
      assignedNodeId: t.assignedNodeId ?? undefined,
      progressPct: t.progressPct ?? undefined,
      lastStage: t.lastStage ?? undefined,
      audioUrl: t.audioUrl ?? undefined,
      filePath: t.filePath ?? undefined,
      fileSize: t.fileSize ?? undefined,
      durationSeconds: t.durationSeconds ?? undefined,
      errorMessage: t.errorMessage ?? undefined,
      tokenName: t.token?.name ?? undefined,
    }));

    const result: MonitoringSummaryDto = {
      activeTasks: tasksWithTokenName,
      stats,
    };

    this.monitoringCache = {
      data: result,
      expiresAt: now + TasksService.MONITORING_CACHE_TTL_MS,
    };

    return result;
  }

  /**
   * Получить все задачи без фильтра по токену (для административного мониторинга)
   */
  async getAllTasksForMonitoring(
    filters: FiltersDto,
  ): Promise<{ tasks: MonitoringTaskRow[]; total: number }> {
    const { page = 1, limit = 100, status, search } = filters;
    const cappedLimit = Math.min(limit, 200);
    const skip = (page - 1) * cappedLimit;
    const validStatuses = Object.values(TaskStatus);
    const statusList: TaskStatus[] =
      status
        ?.trim()
        ?.split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is TaskStatus =>
          validStatuses.includes(s as TaskStatus),
        ) ?? [];
    const where: Prisma.TranscriptionTaskWhereInput = {
      ...(statusList.length > 0 ? { status: { in: statusList } } : {}),
      ...(search
        ? {
            OR: [
              { taskId: { contains: search, mode: 'insensitive' as const } },
              {
                transcriptText: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
              {
                assignedNodeId: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
            ],
          }
        : {}),
    };
    const [rawTasks, total] = await Promise.all([
      this.prisma.transcriptionTask.findMany({
        where,
        skip,
        take: cappedLimit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          taskId: true,
          status: true,
          filePath: true,
          audioUrl: true,
          fileSize: true,
          durationSeconds: true,
          textLength: true,
          processingTime: true,
          createdAt: true,
          startedAt: true,
          completedAt: true,
          assignedNodeId: true,
          leaseExpiresAt: true,
          lastHeartbeatAt: true,
          attempt: true,
          maxAttempts: true,
          progressPct: true,
          lastStage: true,
          executionSource: true,
          errorMessage: true,
          token: {
            select: { name: true },
          },
        },
      }),
      this.prisma.transcriptionTask.count({ where }),
    ]);

    const tasks: MonitoringTaskRow[] = rawTasks.map(({ token, ...rest }) => ({
      ...rest,
      tokenName: token?.name ?? null,
    }));

    return { tasks, total };
  }

  /**
   * Обновляет прогресс выполнения задачи и публикует SSE task.updated
   */
  async updateProgress(
    taskId: string,
    progress: number,
    stage?: string,
    durationSeconds?: number,
  ): Promise<TranscriptionTask> {
    const data: {
      progressPct: number;
      lastStage?: string;
      lastHeartbeatAt: Date;
      durationSeconds?: number;
    } = {
      progressPct: progress,
      lastHeartbeatAt: new Date(),
    };
    if (stage !== undefined) data.lastStage = stage;
    if (durationSeconds !== undefined) data.durationSeconds = durationSeconds;
    const task = await this.prisma.transcriptionTask.update({
      where: { taskId },
      data,
    });
    this.emitTaskUpdated(task);
    return task;
  }

  /**
   * Завершает задачу успешно (идемпотентно через условный updateMany)
   */
  async completeTask(
    taskId: string,
    result: TaskCompletionPayload,
    nodeId?: string | null,
  ): Promise<TranscriptionTask | null> {
    const rawExtended: TaskExtendedResult = result.extended_result
      ? { ...result.extended_result }
      : {};
    if (Array.isArray(rawExtended.segments)) {
      rawExtended.segments = rawExtended.segments.slice(0, 1000);
    }
    const extendedResult = rawExtended as Prisma.InputJsonObject;

    const updated = await this.prisma.transcriptionTask.updateMany({
      where: {
        taskId,
        status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
      },
      data: {
        status: TaskStatus.COMPLETED,
        completedAt: new Date(),
        progressPct: 100,
        lastStage: 'completed',
        transcriptText: result.transcript_text,
        textLength: result.text_length,
        processingTime: result.processing_time,
        durationSeconds: result.duration_seconds,
        extendedResult,
      },
    });

    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
    });

    if (updated.count === 0) {
      this.logger.warn(
        `completeTask: задача ${taskId} не обновлена (статус: ${task?.status ?? 'not found'}), пропуск дубликата`,
      );
      return task;
    }

    this.monitoringCache = null;

    if (task) {
      await this.recordTaskEvent(taskId, TaskEventType.COMPLETED, {
        fromNode: nodeId ?? task.assignedNodeId,
        tokenId: task.tokenId,
      });
      this.emitTaskUpdated(task);
    }

    if (task?.tokenId) {
      try {
        await this.tokensService.updateStatistics(
          task.tokenId,
          result.duration_seconds || 0,
          result.text_length || 0,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Ошибка обновления статистики токена: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (task?.filePath) {
      await this.safeUnlink(task.filePath);
      this.logger.log(`Удален файл после транскрибации: ${task.filePath}`);
    }

    return task;
  }

  /**
   * Фиксирует ошибку при выполнении задачи (идемпотентно через условный updateMany)
   */
  async failTask(
    taskId: string,
    error: string,
    nodeId?: string | null,
  ): Promise<TranscriptionTask | null> {
    const updated = await this.prisma.transcriptionTask.updateMany({
      where: {
        taskId,
        status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
      },
      data: {
        status: TaskStatus.FAILED,
        errorMessage: error,
        completedAt: new Date(),
        lastStage: 'failed',
      },
    });

    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
    });

    if (updated.count === 0) {
      this.logger.warn(
        `failTask: задача ${taskId} не обновлена (статус: ${task?.status ?? 'not found'}), пропуск дубликата`,
      );
      return task;
    }

    this.monitoringCache = null;

    if (task) {
      await this.recordTaskEvent(taskId, TaskEventType.FAILED, {
        fromNode: nodeId ?? task.assignedNodeId,
        reason: error,
        tokenId: task.tokenId,
      });
      this.emitTaskUpdated(task);
    }

    if (task?.filePath) {
      await this.safeUnlink(task.filePath);
      this.logger.log(`Удален файл при ошибке транскрибации: ${task.filePath}`);
    }

    return task;
  }
}
