import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { TaskStatus } from '@prisma/client';
import * as fs from 'fs/promises';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { TokensService } from '../../tokens/services/tokens.service';
import { TasksService, type TaskCompletionPayload } from './tasks.service';

jest.mock('fs/promises', () => ({
  unlink: jest.fn(),
}));

describe('TasksService idempotency', () => {
  let service: TasksService;
  let prismaMock: {
    transcriptionTask: {
      updateMany: jest.Mock;
      findUnique: jest.Mock;
    };
  };
  let tokensServiceMock: {
    updateStatistics: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    (fs.unlink as jest.Mock).mockResolvedValue(undefined);

    prismaMock = {
      transcriptionTask: {
        updateMany: jest.fn(),
        findUnique: jest.fn(),
      },
    };
    tokensServiceMock = {
      updateStatistics: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TasksService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: TokensService, useValue: tokensServiceMock },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    service = module.get<TasksService>(TasksService);
  });

  describe('completeTask', () => {
    const payload: TaskCompletionPayload = {
      task_id: 'task-1',
      transcript_text: 'Привет мир',
      text_length: 10,
      processing_time: 1.5,
      duration_seconds: 12.3,
      extended_result: { segments: [{ text: 'Привет мир' }] },
    };

    it('updates statistics and removes file only once on duplicate calls', async () => {
      const completedTask = {
        taskId: 'task-1',
        status: TaskStatus.COMPLETED,
        tokenId: 'token-1',
        filePath: './uploads/task-1.mp3',
        transcriptText: 'Привет мир',
      };

      prismaMock.transcriptionTask.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      prismaMock.transcriptionTask.findUnique.mockResolvedValue(completedTask);

      const first = await service.completeTask('task-1', payload);
      const second = await service.completeTask('task-1', {
        ...payload,
        transcript_text: 'Перезаписанный текст',
      });

      expect(first).toEqual(completedTask);
      expect(second).toEqual(completedTask);
      expect(prismaMock.transcriptionTask.updateMany).toHaveBeenCalledTimes(2);
      expect(prismaMock.transcriptionTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            taskId: 'task-1',
            status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
          },
        }),
      );
      expect(tokensServiceMock.updateStatistics).toHaveBeenCalledTimes(1);
      expect(tokensServiceMock.updateStatistics).toHaveBeenCalledWith(
        'token-1',
        12.3,
        10,
      );
      expect(fs.unlink).toHaveBeenCalledTimes(1);
      expect(fs.unlink).toHaveBeenCalledWith('./uploads/task-1.mp3');
    });
  });

  describe('failTask', () => {
    it('marks active task as FAILED and removes temp file', async () => {
      const failedTask = {
        taskId: 'task-2',
        status: TaskStatus.FAILED,
        filePath: './uploads/task-2.wav',
        errorMessage: 'OOM',
      };
      prismaMock.transcriptionTask.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.transcriptionTask.findUnique.mockResolvedValue(failedTask);

      const result = await service.failTask('task-2', 'OOM');

      expect(result).toEqual(failedTask);
      expect(fs.unlink).toHaveBeenCalledTimes(1);
      expect(fs.unlink).toHaveBeenCalledWith('./uploads/task-2.wav');
    });

    it('does not overwrite COMPLETED task or delete file on duplicate failTask', async () => {
      const completedTask = {
        taskId: 'task-3',
        status: TaskStatus.COMPLETED,
        filePath: './uploads/task-3.wav',
      };
      prismaMock.transcriptionTask.updateMany.mockResolvedValue({ count: 0 });
      prismaMock.transcriptionTask.findUnique.mockResolvedValue(completedTask);

      const result = await service.failTask('task-3', 'Late worker error');

      expect(result).toEqual(completedTask);
      expect(prismaMock.transcriptionTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            taskId: 'task-3',
            status: { in: [TaskStatus.PENDING, TaskStatus.PROCESSING] },
          },
        }),
      );
      expect(fs.unlink).not.toHaveBeenCalled();
    });
  });
});
