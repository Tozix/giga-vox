import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';
import { TaskStatus, type TranscriptionTask } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import {
  TASK_CREATED,
  TASK_LEASE_EXPIRED,
  WORKERS_CONNECTED,
  WORKERS_DISCONNECT,
} from '../../tasks/events/task.events';
import { DEFAULT_ASR_MODEL } from '../../tasks/models/asr-models';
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

@Injectable()
export class TaskScheduler {
  private readonly logger = new Logger(TaskScheduler.name);
  /** Задачи, отправленные воркерам, но ещё не принятые (task_accept). Очищаем по таймауту. */
  private readonly offeredMap = new Map<
    string,
    { nodeId: string; offeredAt: number }
  >();
  private static readonly OFFER_TTL_MS = 30_000;
  /** mutex для предотвращения race condition при параллельной диспетчеризации */
  private dispatchInProgress = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    private readonly workersGateway: WorkersGateway,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @OnEvent(TASK_CREATED)
  @OnEvent(WORKERS_CONNECTED)
  @OnEvent(WORKERS_DISCONNECT)
  onDispatchTrigger() {
    void this.dispatchPendingTasks();
  }

  @OnEvent(TASK_LEASE_EXPIRED)
  onLeaseExpired() {
    void this.dispatchPendingTasks();
  }

  @Interval(5000)
  async dispatchPendingTasksFallback() {
    await this.dispatchPendingTasks();
  }

  async dispatchPendingTasks() {
    if (this.dispatchInProgress) {
      this.logger.debug('Диспетчеризация уже выполняется, пропускаем');
      return;
    }
    this.dispatchInProgress = true;
    try {
      const connectedIds = this.workersGateway.getConnectedNodeIds();
      const pendingTasks = await this.prisma.transcriptionTask.findMany({
        where: { status: TaskStatus.PENDING },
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
      return raw as StoredTaskParams;
    }
    return {};
  }

  private async dispatchTask(task: TranscriptionTask, connectedIds?: string[]) {
    const ids = connectedIds ?? this.workersGateway.getConnectedNodeIds();
    const availableWorker = await this.workersService.findAvailableNode(ids);

    if (availableWorker) {
      this.logger.log(
        `Отправка задачи ${task.taskId} воркеру ${availableWorker.nodeId}`,
      );

      const nodeToken = this.config.get<string>('NODE_TOKEN');
      const baseUrl =
        this.config.get<string>('API_PUBLIC_URL') ||
        this.config.get<string>('BASE_URL') ||
        'http://localhost:3000';
      let audioUrl = task.audioUrl;
      if (!audioUrl && task.filePath) {
        audioUrl = `${baseUrl}/api/internal/files/${task.taskId}?token=${encodeURIComponent(nodeToken || '')}`;
      }

      const taskParams = this.parseTaskParams(task.taskParams);

      this.offeredMap.set(task.taskId, {
        nodeId: availableWorker.nodeId,
        offeredAt: Date.now(),
      });

      this.workersGateway.server
        .to(`node_${availableWorker.nodeId}`)
        .emit('task_offer', {
          task_id: task.taskId,
          audio_url: audioUrl,
          model: taskParams.model || DEFAULT_ASR_MODEL,
          punctuation_mode: taskParams.punctuationMode || 'basic',
          diarization_enabled: taskParams.diarizationEnabled ?? false,
          speaker_mode: taskParams.speakerMode || 'fixed_2',
          num_speakers: taskParams.numSpeakers,
          max_speakers: taskParams.maxSpeakers,
          attempt: task.attempt,
        });
    }
  }

  /**
   * Вызывается при получении task_accept от воркера — только тогда переводим задачу в PROCESSING.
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

    const updated = await this.prisma.transcriptionTask.updateMany({
      where: { taskId, status: TaskStatus.PENDING },
      data: {
        status: TaskStatus.PROCESSING,
        assignedNodeId: nodeId,
        startedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 30 * 60 * 1000), // 30 minutes
      },
    });
    if (updated.count > 0) {
      this.logger.log(`Задача ${taskId} принята воркером ${nodeId}`);
      return true;
    }
    return false;
  }

  /** Вызывается при task_reject — снимаем предложение, задача остаётся PENDING. */
  rejectOffer(taskId: string): void {
    this.offeredMap.delete(taskId);
    this.logger.debug(`Предложение задачи ${taskId} отклонено воркером`);
  }

  @Cron(CronExpression.EVERY_30_SECONDS)
  async checkLeaseTimeouts() {
    const now = Date.now();
    for (const [taskId, { offeredAt }] of this.offeredMap.entries()) {
      if (now - offeredAt > TaskScheduler.OFFER_TTL_MS) {
        this.offeredMap.delete(taskId);
        this.logger.debug(`Предложение задачи ${taskId} просрочено, снимаем`);
      }
    }

    const timedOutTasks = await this.prisma.transcriptionTask.findMany({
      where: {
        status: TaskStatus.PROCESSING,
        leaseExpiresAt: { lt: new Date() },
      },
    });

    for (const task of timedOutTasks) {
      this.logger.warn(
        `Task ${task.taskId} lease expired, resetting to PENDING`,
      );
      await this.prisma.transcriptionTask.update({
        where: { taskId: task.taskId },
        data: {
          status: TaskStatus.PENDING,
          assignedNodeId: null,
          attempt: { increment: 1 },
        },
      });
      this.eventEmitter.emit(TASK_LEASE_EXPIRED);
    }
  }
}
