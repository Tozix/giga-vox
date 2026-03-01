import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TaskStatus } from '@prisma/client';
import * as fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { TokensService } from '../../tokens/services/tokens.service';
import { CreateTaskDto } from '../models/create-task.dto';

/**
 * Сервис для управления задачами транскрибации
 */
@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokensService: TokensService,
  ) {}

  /**
   * Создает новую задачу на транскрибацию
   */
  async create(dto: CreateTaskDto, tokenId: string | number | null | undefined, filePath?: string) {
    const taskId = uuidv4();
    this.logger.log(`Создание задачи: ${taskId}`);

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

    return this.prisma.transcriptionTask.create({
      data: {
        taskId,
        tokenId: resolvedTokenId,
        status: TaskStatus.PENDING,
        audioUrl: dto.audioUrl,
        filePath,
        taskParams: dto as any,
      },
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
  async updateStatus(taskId: string, status: TaskStatus, data: any = {}) {
    return this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status,
        ...data,
      },
    });
  }
  async getTasksByToken(tokenId: string | null, filters: FiltersDto) {
    const { page = 1, limit = 50, search } = filters;
    const skip = (page - 1) * limit;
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
    const [total, completed, failed, pending] = await Promise.all([
      this.prisma.transcriptionTask.count(),
      this.prisma.transcriptionTask.count({
        where: { status: TaskStatus.COMPLETED },
      }),
      this.prisma.transcriptionTask.count({
        where: { status: TaskStatus.FAILED },
      }),
      this.prisma.transcriptionTask.count({
        where: { status: TaskStatus.PENDING },
      }),
    ]);
    return { total, completed, failed, pending };
  }

  /**
   * Обновляет прогресс выполнения задачи
   */
  async updateProgress(taskId: string, progress: number, stage?: string) {
    return this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        progressPct: progress,
        lastStage: stage,
        lastHeartbeatAt: new Date(),
      },
    });
  }

  /**
   * Завершает задачу успешно
   */
  async completeTask(taskId: string, result: any) {
    const task = await this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status: TaskStatus.COMPLETED,
        completedAt: new Date(),
        transcriptText: result.transcript_text,
        textLength: result.text_length,
        processingTime: result.processing_time,
        durationSeconds: result.duration_seconds,
        extendedResult: result.extended_result,
      },
    });

    // Обновляем статистику токена
    if (task.tokenId) {
      await this.tokensService.updateStatistics(
        task.tokenId,
        result.duration_seconds || 0,
        result.text_length || 0,
      );
    }

    // Удаляем аудиофайл после завершения
    if (task.filePath) {
      try {
        await fs.unlink(task.filePath);
        this.logger.log(`Удален файл после транскрибации: ${task.filePath}`);
      } catch (e: any) {
        if (e.code !== 'ENOENT') {
          this.logger.error(
            `Ошибка при удалении файла ${task.filePath}`,
            e.stack,
          );
        }
      }
    }

    return task;
  }

  /**
   * Фиксирует ошибку при выполнении задачи
   */
  async failTask(taskId: string, error: string) {
    const task = await this.prisma.transcriptionTask.update({
      where: { taskId },
      data: {
        status: TaskStatus.FAILED,
        errorMessage: error,
        completedAt: new Date(),
      },
    });

    // Удаляем аудиофайл даже при ошибке, чтобы место не утекало
    if (task.filePath) {
      try {
        await fs.unlink(task.filePath);
        this.logger.log(
          `Удален файл при ошибке транскрибации: ${task.filePath}`,
        );
      } catch (e: any) {
        if (e.code !== 'ENOENT') {
          this.logger.error(
            `Ошибка при удалении файла ${task.filePath}`,
            e.stack,
          );
        }
      }
    }

    return task;
  }
}
