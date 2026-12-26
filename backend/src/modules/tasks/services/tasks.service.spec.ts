import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { TaskEventType, TaskStatus } from '@prisma/client';
import * as fs from 'fs/promises';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { TokensService } from '../../tokens/services/tokens.service';
import { WorkersService } from '../../workers/services/workers.service';
import { TASK_CREATED } from '../events/task.events';
import { TasksService, type TaskCompletionPayload } from './tasks.service';

jest.mock('fs/promises', () => ({
  unlink: jest.fn(),
  stat: jest.fn(),
  readdir: jest.fn(),
}));

describe('TasksService', () => {
  let service: TasksService;
  let prismaMock: {
    transcriptionTask: {
      updateMany: jest.Mock;
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      groupBy: jest.Mock;
    };
    taskEvent: {
      create: jest.Mock;
    };
    token: {
      findUnique: jest.Mock;
    };
  };
  let tokensServiceMock: { updateStatistics: jest.Mock };
  let workersServiceMock: { getClusterCapabilities: jest.Mock };
  let eventEmitterMock: { emit: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();
    (fs.unlink as jest.Mock).mockResolvedValue(undefined);
    (fs.stat as jest.Mock).mockResolvedValue({
      size: 1024,
      isFile: () => true,
      mtimeMs: Date.now(),
    });
    (fs.readdir as jest.Mock).mockResolvedValue([]);

    prismaMock = {
      transcriptionTask: {
        updateMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      taskEvent: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: 'evt-1',
              ...data,
              createdAt: new Date('2026-12-26T12:00:00.000Z'),
            }),
          ),
      },
      token: {
        findUnique: jest.fn(),
      },
    };
    tokensServiceMock = {
      updateStatistics: jest.fn().mockResolvedValue(undefined),
    };
    workersServiceMock = {
      getClusterCapabilities: jest.fn().mockResolvedValue({
        onlineWorkers: 1,
        totalSlots: 1,
        availableSlots: 1,
        diarizationAvailable: false,
        diarizationFeatureEnabled: false,
        diarizationReason: 'disabled_by_feature_flag',
        models: ['v4_rnnt'],
        defaultModel: 'v4_rnnt',
      }),
    };
    eventEmitterMock = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TasksService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: TokensService, useValue: tokensServiceMock },
        { provide: EventEmitter2, useValue: eventEmitterMock },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('./uploads') },
        },
        { provide: WorkersService, useValue: workersServiceMock },
      ],
    }).compile();

    service = module.get<TasksService>(TasksService);
  });

  describe('create (diarization guard & duplicate cleanup)', () => {
    it('rejects with 400 DIARIZATION_DISABLED and unlinks file when feature flag is off', async () => {
      await expect(
        service.create(
          { diarizationEnabled: true, model: 'v4_rnnt' },
          null,
          './uploads/audio.mp3',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(fs.unlink).toHaveBeenCalledWith('./uploads/audio.mp3');
      expect(prismaMock.transcriptionTask.create).not.toHaveBeenCalled();
    });

    it('rejects with 503 DIARIZATION_UNAVAILABLE and unlinks file when no capable worker exists', async () => {
      workersServiceMock.getClusterCapabilities.mockResolvedValueOnce({
        onlineWorkers: 1,
        totalSlots: 1,
        availableSlots: 1,
        diarizationAvailable: false,
        diarizationFeatureEnabled: true,
        diarizationReason: 'no_capable_worker',
        models: ['v4_rnnt'],
        defaultModel: 'v4_rnnt',
      });

      await expect(
        service.create(
          { diarizationEnabled: true, model: 'v4_rnnt' },
          null,
          './uploads/audio2.mp3',
        ),
      ).rejects.toThrow(ServiceUnavailableException);

      expect(fs.unlink).toHaveBeenCalledWith('./uploads/audio2.mp3');
    });

    it('throws 409 ConflictException and unlinks uploaded file on duplicate active task', async () => {
      prismaMock.transcriptionTask.findFirst.mockResolvedValueOnce({
        taskId: 'existing-task',
      });

      await expect(
        service.create(
          { audioUrl: 'https://example.com/a.mp3', diarizationEnabled: false },
          null,
          './uploads/dup.mp3',
        ),
      ).rejects.toThrow(ConflictException);

      expect(fs.unlink).toHaveBeenCalledWith('./uploads/dup.mp3');
    });
  });

  describe('retryTask', () => {
    it('resets FAILED URL task to PENDING, writes TaskEvent(REASSIGNED), and emits TASK_CREATED', async () => {
      prismaMock.transcriptionTask.findUnique.mockResolvedValueOnce({
        taskId: 'task-failed',
        tokenId: 'tok-1',
        status: TaskStatus.FAILED,
        audioUrl: 'https://example.com/audio.mp3',
        filePath: null,
        attempt: 1,
        maxAttempts: 3,
        taskParams: { diarizationEnabled: false },
      });
      prismaMock.transcriptionTask.update.mockResolvedValueOnce({
        taskId: 'task-failed',
        tokenId: 'tok-1',
        status: TaskStatus.PENDING,
        attempt: 2,
        maxAttempts: 3,
        progressPct: 0,
        lastStage: null,
        assignedNodeId: null,
        durationSeconds: null,
        errorMessage: null,
        events: [],
      });

      const res = await service.retryTask('task-failed', 'tok-1');

      expect(res.status).toBe(TaskStatus.PENDING);
      const createArgs = prismaMock.taskEvent.create.mock.calls[0] as [
        { data: { taskId: string; eventType: TaskEventType } },
      ];
      expect(createArgs[0].data).toMatchObject({
        taskId: 'task-failed',
        eventType: TaskEventType.REASSIGNED,
      });
      expect(eventEmitterMock.emit).toHaveBeenCalledWith(TASK_CREATED, {
        taskId: 'task-failed',
      });
    });

    it('throws ForbiddenException when another API token tries to retry task', async () => {
      prismaMock.transcriptionTask.findUnique.mockResolvedValueOnce({
        taskId: 'task-other',
        tokenId: 'tok-owner',
        status: TaskStatus.FAILED,
        audioUrl: 'https://example.com/a.mp3',
      });

      await expect(
        service.retryTask('task-other', 'tok-intruder'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('completeTask idempotency', () => {
    const payload: TaskCompletionPayload = {
      task_id: 'task-1',
      transcript_text: 'Привет мир',
      text_length: 10,
      processing_time: 1.5,
      duration_seconds: 12.3,
      extended_result: { segments: [{ text: 'Привет мир' }] },
    };

    it('updates statistics, writes TaskEvent(COMPLETED), and removes file only once', async () => {
      const completedTask = {
        taskId: 'task-1',
        status: TaskStatus.COMPLETED,
        tokenId: 'token-1',
        filePath: './uploads/task-1.mp3',
        transcriptText: 'Привет мир',
        assignedNodeId: 'worker-1',
        progressPct: 100,
        lastStage: 'completed',
        durationSeconds: 12.3,
        errorMessage: null,
      };

      prismaMock.transcriptionTask.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      prismaMock.transcriptionTask.findUnique.mockResolvedValue(completedTask);

      const first = await service.completeTask('task-1', payload, 'worker-1');
      const second = await service.completeTask(
        'task-1',
        { ...payload, transcript_text: 'Перезаписанный текст' },
        'worker-1',
      );

      expect(first).toEqual(completedTask);
      expect(second).toEqual(completedTask);
      expect(tokensServiceMock.updateStatistics).toHaveBeenCalledTimes(1);
      expect(fs.unlink).toHaveBeenCalledTimes(1);
      expect(fs.unlink).toHaveBeenCalledWith('./uploads/task-1.mp3');
      expect(prismaMock.taskEvent.create).toHaveBeenCalledTimes(1);
      const completeArgs = prismaMock.taskEvent.create.mock.calls[0] as [
        { data: { taskId: string; eventType: TaskEventType } },
      ];
      expect(completeArgs[0].data).toMatchObject({
        taskId: 'task-1',
        eventType: TaskEventType.COMPLETED,
      });
    });
  });

  describe('failTask idempotency', () => {
    it('marks active task as FAILED, writes TaskEvent(FAILED), and removes temp file', async () => {
      const failedTask = {
        taskId: 'task-2',
        status: TaskStatus.FAILED,
        tokenId: null,
        assignedNodeId: 'worker-1',
        filePath: './uploads/task-2.wav',
        errorMessage: 'OOM',
        progressPct: 10,
        lastStage: 'failed',
        durationSeconds: null,
      };
      prismaMock.transcriptionTask.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.transcriptionTask.findUnique.mockResolvedValue(failedTask);

      const result = await service.failTask('task-2', 'OOM', 'worker-1');

      expect(result).toEqual(failedTask);
      expect(fs.unlink).toHaveBeenCalledWith('./uploads/task-2.wav');
      const failArgs = prismaMock.taskEvent.create.mock.calls[0] as [
        { data: { taskId: string; eventType: TaskEventType; reason: string } },
      ];
      expect(failArgs[0].data).toMatchObject({
        taskId: 'task-2',
        eventType: TaskEventType.FAILED,
        reason: 'OOM',
      });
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
      expect(fs.unlink).not.toHaveBeenCalled();
    });
  });

  describe('getStatistics scoping', () => {
    it('filters by tokenId when non-null and aggregates all when null (admin)', async () => {
      prismaMock.transcriptionTask.groupBy.mockResolvedValueOnce([
        { status: TaskStatus.COMPLETED, _count: 4 },
        { status: TaskStatus.PROCESSING, _count: 1 },
      ]);

      const scoped = await service.getStatistics('tok-42');
      expect(prismaMock.transcriptionTask.groupBy).toHaveBeenCalledWith({
        by: ['status'],
        where: { tokenId: 'tok-42' },
        _count: true,
      });
      expect(scoped).toEqual({
        total: 5,
        completed: 4,
        failed: 0,
        pending: 0,
        processing: 1,
      });

      prismaMock.transcriptionTask.groupBy.mockResolvedValueOnce([
        { status: TaskStatus.PENDING, _count: 2 },
      ]);
      const global = await service.getStatistics(null);
      expect(prismaMock.transcriptionTask.groupBy).toHaveBeenCalledWith({
        by: ['status'],
        _count: true,
      });
      expect(global.total).toBe(2);
      expect(global.pending).toBe(2);
    });
  });
});
