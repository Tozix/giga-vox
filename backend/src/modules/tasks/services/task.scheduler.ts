import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';
import { TaskStatus } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { WorkersGateway } from '../../workers/services/workers.gateway';
import { WorkersService } from '../../workers/services/workers.service';

@Injectable()
export class TaskScheduler {
  private readonly logger = new Logger(TaskScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    private readonly workersGateway: WorkersGateway,
  ) {}

  @Interval(1000)
  async dispatchPendingTasks() {
    const pendingTasks = await this.prisma.transcriptionTask.findMany({
      where: { status: TaskStatus.PENDING },
      take: 10,
    });

    for (const task of pendingTasks) {
      await this.dispatchTask(task);
    }
  }

  private async dispatchTask(task: any) {
    const availableWorker = await this.workersService.findAvailableNode();

    if (availableWorker) {
      this.logger.log(
        `Отправка задачи ${task.taskId} воркеру ${availableWorker.nodeId}`,
      );

      // URL аудио: либо из задачи (audioUrl), либо раздача загруженного файла
      const nodeToken = this.config.get<string>('NODE_TOKEN');
      const baseUrl =
        this.config.get<string>('API_PUBLIC_URL') ||
        this.config.get<string>('BASE_URL') ||
        'http://localhost:3000';
      let audioUrl = task.audioUrl;
      if (!audioUrl && task.filePath) {
        audioUrl = `${baseUrl}/api/internal/files/${task.taskId}?token=${encodeURIComponent(nodeToken || '')}`;
      }

      // Сначала инкрементируем задачи на воркере, чтобы другие вызовы планировщика это увидели
      await this.workersService.incrementActiveJobs(availableWorker.nodeId);

      // Обновляем состояние задачи
      await this.prisma.transcriptionTask.update({
        where: { taskId: task.taskId },
        data: {
          status: TaskStatus.PROCESSING,
          assignedNodeId: availableWorker.nodeId,
          startedAt: new Date(),
          leaseExpiresAt: new Date(Date.now() + 600 * 1000), // 10 минут
        },
      });

      // Отправляем задачу воркеру
      this.workersGateway.server
        .to(`node_${availableWorker.nodeId}`)
        .emit('task_offer', {
          task_id: task.taskId,
          audio_url: audioUrl,
          model: task.taskParams?.['model'] || 'v3_rnnt',
          punctuation_mode: task.taskParams?.['punctuationMode'] || 'basic',
          diarization_enabled: task.taskParams?.['diarizationEnabled'] || false,
          speaker_mode: task.taskParams?.['speakerMode'] || 'fixed_2',
          num_speakers: task.taskParams?.['numSpeakers'],
          max_speakers: task.taskParams?.['maxSpeakers'],
          attempt: task.attempt,
        });
    }
  }

  @Cron(CronExpression.EVERY_30_SECONDS)
  async checkLeaseTimeouts() {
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
    }
  }
}
