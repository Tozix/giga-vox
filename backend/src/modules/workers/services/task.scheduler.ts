import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';
import {
  TaskEventType,
  TaskStatus,
  type TranscriptionTask,
} from '@prisma/client';
import { TASK_LEASE_TIMEOUT_SECONDS } from '../../../core/config/server-limits';
import { PrismaService } from '../../../core/prisma/prisma.service';
import {
  TASK_CREATED,
  TASK_LEASE_EXPIRED,
  WORKERS_CONNECTED,
  WORKERS_DISCONNECT,
} from '../../tasks/events/task.events';
import { DEFAULT_ASR_MODEL } from '../../tasks/models/asr-models';
import { TasksService } from '../../tasks/services/tasks.service';
import { WorkersGateway } from './workers.gateway';
import { WorkersService } from './workers.service';

interface StoredTaskParams {
  model?: string;
  punctuationMode?: string;
  diarizationEnabled?: boolean;
  speakerMode?: string;
  numSpeakers?: number;
  maxSpeakers?: number;
}

interface RejectedNodeEntry {
  expiresAt: number;
  reason?: string;
}

@Injectable()
export class TaskScheduler {
  private readonly logger = new Logger(TaskScheduler.name);
  /** Задачи, отправленные воркерам, но ещё не принятые (task_accept). */
  private readonly offeredMap = new Map<
    string,
    { nodeId: string; offeredAt: number }
  >();
  /** Временный бан повторного оффера задачи на воркер, который её отклонил. */
  private readonly rejectedNodesMap = new Map<
    string,
    Map<string, RejectedNodeEntry>
  >();
  private static readonly OFFER_TTL_MS = 30_000;
  private static readonly DEFAULT_REJECT_COOLDOWN_MS = 15_000;
  private static readonly UNSUPPORTED_DIARIZATION_COOLDOWN_MS = 5 * 60_000;
  /** mutex для предотвращения race condition при параллельной диспетчеризации */
  private dispatchInProgress = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    @Inject(forwardRef(() => WorkersGateway))
    private readonly workersGateway: WorkersGateway,
    @Inject(forwardRef(() => TasksService))
    private readonly tasksService: TasksService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @OnEvent(TASK_CREATED)
  @OnEvent(WORKERS_CONNECTED)
  @OnEvent(WORKERS_DISCONNECT)
  onDispatchTrigger(): void {
    void this.dispatchPendingTasks();
  }

  @OnEvent(TASK_LEASE_EXPIRED)
  onLeaseExpired(): void {
    void this.dispatchPendingTasks();
  }

  @Interval(5000)
  async dispatchPendingTasksFallback(): Promise<void> {
    await this.dispatchPendingTasks();
  }

  async dispatchPendingTasks(): Promise<void> {
    if (this.dispatchInProgress) {
      this.logger.debug('Диспетчеризация уже выполняется, пропускаем');
      return;
    }
    this.dispatchInProgress = true;
    try {
      const connectedIds = this.workersGateway.getConnectedNodeIds();
      if (connectedIds.length === 0) {
        return;
      }

      const pendingTasks = await this.prisma.transcriptionTask.findMany({
        where: { status: TaskStatus.PENDING },
        orderBy: { createdAt: 'asc' },
        take: 10,
      });

      const now = Date.now();
      for (const task of pendingTasks) {
        const offered = this.offeredMap.get(task.taskId);
        if (offered && now - offered.offeredAt < TaskScheduler.OFFER_TTL_MS) {
          continue;
        }
        if (offered) {
          this.offeredMap.delete(task.taskId);
        }
        await this.dispatchTask(task, connectedIds);
      }
    } finally {
      this.dispatchInProgress = false;
    }
  }

  private parseTaskParams(
    raw: TranscriptionTask['taskParams'],
  ): StoredTaskParams {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw;
      return {
        model: typeof obj.model === 'string' ? obj.model : undefined,
        punctuationMode:
          typeof obj.punctuationMode === 'string'
            ? obj.punctuationMode
            : undefined,
        diarizationEnabled:
          typeof obj.diarizationEnabled === 'boolean'
            ? obj.diarizationEnabled
            : undefined,
        speakerMode:
          typeof obj.speakerMode === 'string' ? obj.speakerMode : undefined,
        numSpeakers:
          typeof obj.numSpeakers === 'number' ? obj.numSpeakers : undefined,
        maxSpeakers:
          typeof obj.maxSpeakers === 'number' ? obj.maxSpeakers : undefined,
      };
    }
    return {};
  }

  private getExcludedNodesForTask(taskId: string): Set<string> | undefined {
    const entries = this.rejectedNodesMap.get(taskId);
    if (!entries || entries.size === 0) {
      return undefined;
    }
    const now = Date.now();
    const excluded = new Set<string>();
    for (const [nodeId, entry] of entries.entries()) {
      if (entry.expiresAt > now) {
        excluded.add(nodeId);
      } else {
        entries.delete(nodeId);
      }
    }
    if (entries.size === 0) {
      this.rejectedNodesMap.delete(taskId);
    }
    return excluded.size > 0 ? excluded : undefined;
  }

  private async dispatchTask(
    task: TranscriptionTask,
    connectedIds?: string[],
  ): Promise<void> {
    const ids = connectedIds ?? this.workersGateway.getConnectedNodeIds();
    const taskParams = this.parseTaskParams(task.taskParams);
    const requiresDiarization = Boolean(taskParams.diarizationEnabled);
    const excludedNodes = this.getExcludedNodesForTask(task.taskId);

    const availableWorker = await this.workersService.findAvailableNode(
      ids,
      requiresDiarization,
      excludedNodes,
    );

    if (!availableWorker) {
      return;
    }

    const baseUrl = (
      this.config.get<string>('API_PUBLIC_URL') ||
      this.config.get<string>('BASE_URL') ||
      'http://localhost:3000'
    ).replace(/\/+$/, '');

    let audioUrl = task.audioUrl;
    let authRequired = false;
    if (!audioUrl && task.filePath) {
      audioUrl = `${baseUrl}/api/internal/files/${task.taskId}`;
      authRequired = true;
    }

    if (!audioUrl) {
      this.logger.warn(
        `Задача ${task.taskId} не имеет ни audioUrl, ни filePath — пропуск отправки`,
      );
      return;
    }

    const sent = this.workersGateway.sendToNode(
      availableWorker.nodeId,
      'task_offer',
      {
        task_id: task.taskId,
        audio_url: audioUrl,
        auth_required: authRequired,
        model: taskParams.model || DEFAULT_ASR_MODEL,
        punctuation_mode: taskParams.punctuationMode || 'basic',
        diarization_enabled: requiresDiarization,
        speaker_mode: taskParams.speakerMode || 'fixed_2',
        num_speakers: taskParams.numSpeakers ?? null,
        max_speakers: taskParams.maxSpeakers ?? null,
        attempt: task.attempt,
      },
    );

    if (sent) {
      this.offeredMap.set(task.taskId, {
        nodeId: availableWorker.nodeId,
        offeredAt: Date.now(),
      });
      this.logger.log(
        `Отправлено предложение задачи ${task.taskId} воркеру ${availableWorker.nodeId} (diarization=${requiresDiarization})`,
      );
    }
  }

  /**
   * Вызывается при получении task_accept от воркера — атомарно переводим задачу из PENDING в PROCESSING.
   */
  async acceptOffer(taskId: string, nodeId: string): Promise<boolean> {
    const offered = this.offeredMap.get(taskId);
    if (!offered || offered.nodeId !== nodeId) {
      this.logger.warn(
        `task_accept для ${taskId} от ${nodeId}: предложение не найдено или не от этого воркера`,
      );
      return false;
    }
    this.offeredMap.delete(taskId);
    this.rejectedNodesMap.delete(taskId);

    const startedAt = new Date();
    const updated = await this.prisma.transcriptionTask.updateMany({
      where: { taskId, status: TaskStatus.PENDING },
      data: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: nodeId,
        startedAt,
        leaseExpiresAt: new Date(
          Date.now() + TASK_LEASE_TIMEOUT_SECONDS * 1000,
        ),
      },
    });

    if (updated.count === 0) {
      return false;
    }

    await this.workersService.incrementActiveJobs(nodeId);
    await this.workersService.emitWorkersUpdated();

    const task = await this.prisma.transcriptionTask.findUnique({
      where: { taskId },
    });

    if (task) {
      const eventType =
        task.attempt > 0 ? TaskEventType.REASSIGNED : TaskEventType.ASSIGNED;
      await this.tasksService.recordTaskEvent(taskId, eventType, {
        toNode: nodeId,
        tokenId: task.tokenId,
      });
      this.tasksService.emitTaskUpdated(task);
    }

    this.logger.log(`Задача ${taskId} принята воркером ${nodeId}`);
    return true;
  }

  /**
   * Вызывается при task_reject — снимаем предложение и временно исключаем этот воркер для задачи.
   */
  rejectOffer(taskId: string, nodeId?: string, reason?: string): void {
    const offered = this.offeredMap.get(taskId);
    const rejectingNodeId = nodeId ?? offered?.nodeId;
    this.offeredMap.delete(taskId);

    if (rejectingNodeId) {
      let nodeMap = this.rejectedNodesMap.get(taskId);
      if (!nodeMap) {
        nodeMap = new Map<string, RejectedNodeEntry>();
        this.rejectedNodesMap.set(taskId, nodeMap);
      }
      const cooldownMs =
        reason === 'unsupported_diarization'
          ? TaskScheduler.UNSUPPORTED_DIARIZATION_COOLDOWN_MS
          : TaskScheduler.DEFAULT_REJECT_COOLDOWN_MS;
      nodeMap.set(rejectingNodeId, {
        expiresAt: Date.now() + cooldownMs,
        reason,
      });
    }

    this.logger.debug(
      `Предложение задачи ${taskId} отклонено воркером ${rejectingNodeId ?? 'unknown'} (reason=${reason ?? 'none'})`,
    );
  }

  @Cron(CronExpression.EVERY_30_SECONDS)
  async checkLeaseTimeouts(): Promise<void> {
    const now = Date.now();
    for (const [taskId, { offeredAt }] of this.offeredMap.entries()) {
      if (now - offeredAt > TaskScheduler.OFFER_TTL_MS) {
        this.offeredMap.delete(taskId);
        this.logger.debug(`Предложение задачи ${taskId} просрочено, снимаем`);
      }
    }

    for (const [taskId, nodeMap] of this.rejectedNodesMap.entries()) {
      for (const [nodeId, entry] of nodeMap.entries()) {
        if (entry.expiresAt <= now) {
          nodeMap.delete(nodeId);
        }
      }
      if (nodeMap.size === 0) {
        this.rejectedNodesMap.delete(taskId);
      }
    }

    const timedOutTasks = await this.prisma.transcriptionTask.findMany({
      where: {
        status: TaskStatus.PROCESSING,
        leaseExpiresAt: { lt: new Date() },
      },
    });

    for (const task of timedOutTasks) {
      const nextAttempt = task.attempt + 1;
      await this.tasksService.recordTaskEvent(
        task.taskId,
        TaskEventType.LEASE_EXPIRED,
        {
          fromNode: task.assignedNodeId,
          reason: `Lease expired (attempt ${nextAttempt}/${task.maxAttempts})`,
          tokenId: task.tokenId,
        },
      );

      if (nextAttempt >= task.maxAttempts) {
        this.logger.warn(
          `Задача ${task.taskId}: lease истёк, достигнут лимит попыток (${nextAttempt}/${task.maxAttempts}) — перевод в FAILED`,
        );
        await this.prisma.transcriptionTask.update({
          where: { taskId: task.taskId },
          data: { attempt: nextAttempt, leaseExpiresAt: null },
        });
        await this.tasksService.failTask(
          task.taskId,
          `Превышено максимальное число попыток (${task.maxAttempts}) из-за истечения lease`,
          task.assignedNodeId,
        );
      } else {
        this.logger.warn(
          `Задача ${task.taskId}: lease истёк, возврат в PENDING (попытка ${nextAttempt}/${task.maxAttempts})`,
        );
        const updatedTask = await this.prisma.transcriptionTask.update({
          where: { taskId: task.taskId },
          data: {
            status: TaskStatus.PENDING,
            assignedNodeId: null,
            leaseExpiresAt: null,
            attempt: nextAttempt,
          },
        });
        await this.tasksService.recordTaskEvent(
          task.taskId,
          TaskEventType.REASSIGNED,
          {
            fromNode: task.assignedNodeId,
            reason: 'Lease expired, requeued to PENDING',
            tokenId: task.tokenId,
          },
        );
        this.tasksService.emitTaskUpdated(updatedTask);
        this.eventEmitter.emit(TASK_LEASE_EXPIRED);
      }
    }
  }
}
