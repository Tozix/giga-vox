import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TaskStatus, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { TokensService } from '../../tokens/services/tokens.service';
import { TASK_CREATED } from '../events/task.events';
import { CreateTaskDto } from '../models/create-task.dto';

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

/**
 * Сервис для управления задачами транскрибации
 */
@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokensService: TokensService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Создает новую задачу на транскрибацию
   */
  async create(
    dto: CreateTaskDto,
    tokenId: string | number | null | undefined,
    filePath?: string,
  ) {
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
        throw new Error(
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

    return this.prisma.transcriptionTask
      .create({
        data: {
          taskId,
          tokenId: resolvedTokenId,
          status: TaskStatus.PENDING,
          audioUrl: dto.audioUrl,
          filePath,
          taskParams: dto as unknown as Prisma.InputJsonValue,
        },
      })
      .then((task) => {
        this.eventEmitter.emit(TASK_CREATED, { taskId: task.taskId });
        return task;
      });
  }

  /**
   * Возвращает задачу в PENDING для повторной раздачи. Вызывается при отключении воркера.
   */
  async resetTasksAssignedToNode(nodeId: string) {
    const result = await this.prisma.transcriptionTask.updateMany({
      where: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: nodeId,
      },
      data: {
        status: TaskStatus.PENDING,
        assignedNodeId: null,
      },
    });
    if (result.count > 0) {
      this.logger.log(
        `Задачи, назначенные отключённому воркеру ${nodeId}, возвращены в PENDING: ${result.count}`,
      );
    }
    return result;
  }

  /**
   * Возвращает в PENDING задачи, назначенные нодам, которых нет в списке подключённых.
   * Вызывается при подключении воркера, чтобы «призрачные» назначения сразу раздались.
   */
  async resetTasksAssignedToDisconnectedNodes(connectedNodeIds: string[]) {
    const connectedSet = new Set(connectedNodeIds);
    const stuck = await this.prisma.transcriptionTask.findMany({
      where: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: { not: null },
      },
      select: { taskId: true, assignedNodeId: true },
    });
    const toReset = stuck.filter(
      (t) => t.assignedNodeId && !connectedSet.has(t.assignedNodeId),
    );
    if (toReset.length === 0) return { count: 0 };
    const taskIds = toReset.map((t) => t.taskId);
    await this.prisma.transcriptionTask.updateMany({
      where: { taskId: { in: taskIds } },
      data: { status: TaskStatus.PENDING, assignedNodeId: null },
    });
    this.logger.log(
      `Задачи, назначенные отключённым нодам, возвращены в PENDING: ${toReset.length}`,
    );
    return { count: toReset.length };
  }

  /**
   * Сбрасывает в PENDING задачи, которые «зависли» (PROCESSING/ASSIGNED),
   * если их исполнитель (assignedNodeId) не в списке онлайн-нод.
   */
  async recoverStuckTasks(onlineNodeIds: string[]) {
    const onlineSet = new Set(onlineNodeIds);
    const stuck = await this.prisma.transcriptionTask.findMany({
      where: {
        status: { in: [TaskStatus.PROCESSING, TaskStatus.PENDING] }, // PENDING тоже проверяем, если там назначен nodeId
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
      },
    });

    this.logger.log(
      `Восстановлено зависших задач: ${toReset.length} (ноды были оффлайн при запуске)`,
    );
    return { count: toReset.length };
  }

  /**
   * Возвращает статус задачи по taskId (для идемпотентной обработки результата).
   */
  async getTaskStatus(taskId: string): Promise<{ status: TaskStatus } | null> {
    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      select: { status: true },
    });
    return task;
  }

  /**
   * Находит информацию о задаче по её уникальному идентификатору (без исключения)
   */
  async findByTaskId(taskId: string) {
    return this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      select: { taskId: true, filePath: true, status: true },
    });
  }

  /**
   * Находит информацию о задаче по её уникальному идентификатору
   */
  async findOne(taskId: string) {
    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
      include: { events: true },
    });
    if (!task) {
      throw new NotFoundException(`Задача ${taskId} не найдена`);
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
  ) {
    return this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status,
        ...data,
      },
    });
  }
  async getTasksByToken(tokenId: string | null, filters: FiltersDto) {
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
    const where = {
      tokenId,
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
   * Собирает агрегированную статистику по статусам всех задач
   */
  async getStatistics() {
    const groups = await this.prisma.transcriptionTask.groupBy({
      by: ['status'],
      _count: true,
    });
    const result = { total: 0, completed: 0, failed: 0, pending: 0 };
    for (const g of groups) {
      const count = g._count;
      result.total += count;
      if (g.status === TaskStatus.COMPLETED) result.completed = count;
      else if (g.status === TaskStatus.FAILED) result.failed = count;
      else if (g.status === TaskStatus.PENDING) result.pending = count;
    }
    return result;
  }

  private monitoringCache: {
    data: any;
    expiresAt: number;
  } | null = null;
  private static readonly MONITORING_CACHE_TTL_MS = 2000;

  async getMonitoringSummary() {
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

    const tasksWithTokenName = activeTasks.map((t: any) => ({
      ...t,
      tokenName: t.token?.name ?? null,
    }));

    const result = { activeTasks: tasksWithTokenName, stats };

    this.monitoringCache = {
      data: result,
      expiresAt: now + TasksService.MONITORING_CACHE_TTL_MS,
    };

    return result;
  }

  /**
   * Получить все задачи без фильтра по токену (для мониторинга)
   */
  async getAllTasksForMonitoring(filters: FiltersDto) {
    const { page = 1, limit = 100, status } = filters;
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
    const where = {
      ...(statusList.length > 0 ? { status: { in: statusList } } : {}),
    };
    const [tasks, total] = await Promise.all([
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
    return { tasks, total };
  }

  /**
   * Обновляет прогресс выполнения задачи
   */
  async updateProgress(
    taskId: string,
    progress: number,
    stage?: string,
    durationSeconds?: number,
  ) {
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
    return this.prisma.transcriptionTask.update({
      where: { taskId },
      data,
    });
  }

  /**
   * Завершает задачу успешно (идемпотентно через условный updateMany)
   */
  async completeTask(taskId: string, result: TaskCompletionPayload) {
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

    if (task?.tokenId) {
      try {
        await this.tokensService.updateStatistics(
          task.tokenId,
          result.duration_seconds || 0,
          result.text_length || 0,
        );
      } catch (err) {
        this.logger.error(`Ошибка обновления статистики токена: ${err}`);
      }
    }

    // Удаляем аудиофайл после завершения
    if (task?.filePath) {
      try {
        await fs.unlink(task.filePath);
        this.logger.log(`Удален файл после транскрибации: ${task.filePath}`);
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== 'ENOENT') {
          this.logger.error(
            `Ошибка при удалении файла ${task.filePath}`,
            err.stack,
          );
        }
      }
    }

    return task;
  }

  /**
   * Фиксирует ошибку при выполнении задачи (идемпотентно через условный updateMany)
   */
  async failTask(taskId: string, error: string) {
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

    // Удаляем аудиофайл даже при ошибке, чтобы место не утекало
    if (task?.filePath) {
      try {
        await fs.unlink(task.filePath);
        this.logger.log(
          `Удален файл при ошибке транскрибации: ${task.filePath}`,
        );
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== 'ENOENT') {
          this.logger.error(
            `Ошибка при удалении файла ${task.filePath}`,
            err.stack,
          );
        }
      }
    }

    return task;
  }
}
