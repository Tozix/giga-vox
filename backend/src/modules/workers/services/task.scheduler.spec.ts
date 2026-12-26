import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { TaskEventType, TaskStatus } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { TasksService } from '../../tasks/services/tasks.service';
import { TaskScheduler } from './task.scheduler';
import { WorkersGateway } from './workers.gateway';
import { WorkersService } from './workers.service';

describe('TaskScheduler', () => {
  let scheduler: TaskScheduler;
  let prismaMock: {
    transcriptionTask: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
    };
  };
  let workersServiceMock: {
    findAvailableNode: jest.Mock;
    incrementActiveJobs: jest.Mock;
    emitWorkersUpdated: jest.Mock;
  };
  let workersGatewayMock: {
    getConnectedNodeIds: jest.Mock;
    sendToNode: jest.Mock;
  };
  let tasksServiceMock: {
    recordTaskEvent: jest.Mock;
    emitTaskUpdated: jest.Mock;
    failTask: jest.Mock;
  };
  let eventEmitterMock: { emit: jest.Mock };

  beforeEach(async () => {
    prismaMock = {
      transcriptionTask: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
    };
    workersServiceMock = {
      findAvailableNode: jest.fn(),
      incrementActiveJobs: jest.fn().mockResolvedValue(undefined),
      emitWorkersUpdated: jest.fn().mockResolvedValue(undefined),
    };
    workersGatewayMock = {
      getConnectedNodeIds: jest.fn().mockReturnValue(['worker-1']),
      sendToNode: jest.fn().mockReturnValue(true),
    };
    tasksServiceMock = {
      recordTaskEvent: jest.fn().mockResolvedValue(undefined),
      emitTaskUpdated: jest.fn(),
      failTask: jest.fn().mockResolvedValue(undefined),
    };
    eventEmitterMock = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TaskScheduler,
        { provide: PrismaService, useValue: prismaMock },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'API_PUBLIC_URL' ? 'http://master:3000' : undefined,
            ),
          },
        },
        { provide: WorkersService, useValue: workersServiceMock },
        { provide: WorkersGateway, useValue: workersGatewayMock },
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: EventEmitter2, useValue: eventEmitterMock },
      ],
    }).compile();

    scheduler = module.get<TaskScheduler>(TaskScheduler);
  });

  it('dispatches local file task with clean internal URL and auth_required=true (no ?token=)', async () => {
    prismaMock.transcriptionTask.findMany.mockResolvedValueOnce([
      {
        taskId: 'task-file-1',
        status: TaskStatus.PENDING,
        audioUrl: null,
        filePath: './uploads/abc.mp3',
        attempt: 0,
        taskParams: { model: 'v4_rnnt', diarizationEnabled: false },
      },
    ]);
    workersServiceMock.findAvailableNode.mockResolvedValueOnce({
      nodeId: 'worker-1',
    });

    await scheduler.dispatchPendingTasks();

    expect(workersGatewayMock.sendToNode).toHaveBeenCalledWith(
      'worker-1',
      'task_offer',
      expect.objectContaining({
        task_id: 'task-file-1',
        audio_url: 'http://master:3000/api/internal/files/task-file-1',
        auth_required: true,
        diarization_enabled: false,
      }),
    );
  });

  it('atomically transitions PENDING -> PROCESSING on acceptOffer and records TaskEvent(ASSIGNED)', async () => {
    prismaMock.transcriptionTask.findMany.mockResolvedValueOnce([
      {
        taskId: 'task-1',
        status: TaskStatus.PENDING,
        audioUrl: 'https://example.com/a.mp3',
        filePath: null,
        attempt: 0,
        taskParams: {},
      },
    ]);
    workersServiceMock.findAvailableNode.mockResolvedValueOnce({
      nodeId: 'worker-1',
    });
    await scheduler.dispatchPendingTasks();

    prismaMock.transcriptionTask.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.transcriptionTask.findUnique.mockResolvedValueOnce({
      taskId: 'task-1',
      tokenId: 'tok-1',
      status: TaskStatus.PROCESSING,
      attempt: 0,
      assignedNodeId: 'worker-1',
    });

    const accepted = await scheduler.acceptOffer('task-1', 'worker-1');

    expect(accepted).toBe(true);
    expect(prismaMock.transcriptionTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: 'task-1', status: TaskStatus.PENDING },
      }),
    );
    expect(tasksServiceMock.recordTaskEvent).toHaveBeenCalledWith(
      'task-1',
      TaskEventType.ASSIGNED,
      expect.objectContaining({ toNode: 'worker-1', tokenId: 'tok-1' }),
    );
  });

  it('excludes rejecting node after task_reject(unsupported_diarization)', async () => {
    scheduler.rejectOffer('task-diar', 'worker-1', 'unsupported_diarization');
    prismaMock.transcriptionTask.findMany.mockResolvedValueOnce([
      {
        taskId: 'task-diar',
        status: TaskStatus.PENDING,
        audioUrl: 'https://example.com/a.mp3',
        filePath: null,
        attempt: 0,
        taskParams: { diarizationEnabled: true },
      },
    ]);
    workersServiceMock.findAvailableNode.mockResolvedValueOnce(null);

    await scheduler.dispatchPendingTasks();

    expect(workersServiceMock.findAvailableNode).toHaveBeenCalledWith(
      ['worker-1'],
      true,
      new Set(['worker-1']),
    );
  });

  it('terminates task in FAILED when lease expires and attempt + 1 >= maxAttempts', async () => {
    prismaMock.transcriptionTask.findMany.mockResolvedValueOnce([
      {
        taskId: 'task-max',
        tokenId: 'tok-1',
        status: TaskStatus.PROCESSING,
        assignedNodeId: 'worker-1',
        attempt: 2,
        maxAttempts: 3,
      },
    ]);
    prismaMock.transcriptionTask.update.mockResolvedValueOnce({
      taskId: 'task-max',
      attempt: 3,
    });

    await scheduler.checkLeaseTimeouts();

    expect(tasksServiceMock.recordTaskEvent).toHaveBeenCalledWith(
      'task-max',
      TaskEventType.LEASE_EXPIRED,
      expect.objectContaining({ fromNode: 'worker-1' }),
    );
    expect(tasksServiceMock.failTask).toHaveBeenCalledWith(
      'task-max',
      expect.stringContaining('3'),
      'worker-1',
    );
    expect(eventEmitterMock.emit).not.toHaveBeenCalled();
  });

  it('requeues task to PENDING with LEASE_EXPIRED + REASSIGNED when attempts remain', async () => {
    prismaMock.transcriptionTask.findMany.mockResolvedValueOnce([
      {
        taskId: 'task-retry',
        tokenId: null,
        status: TaskStatus.PROCESSING,
        assignedNodeId: 'worker-1',
        attempt: 0,
        maxAttempts: 3,
      },
    ]);
    prismaMock.transcriptionTask.update.mockResolvedValueOnce({
      taskId: 'task-retry',
      tokenId: null,
      status: TaskStatus.PENDING,
      assignedNodeId: null,
      attempt: 1,
      progressPct: 0,
      lastStage: null,
      durationSeconds: null,
      errorMessage: null,
    });

    await scheduler.checkLeaseTimeouts();

    expect(tasksServiceMock.failTask).not.toHaveBeenCalled();
    expect(tasksServiceMock.recordTaskEvent).toHaveBeenCalledWith(
      'task-retry',
      TaskEventType.LEASE_EXPIRED,
      expect.anything(),
    );
    expect(tasksServiceMock.recordTaskEvent).toHaveBeenCalledWith(
      'task-retry',
      TaskEventType.REASSIGNED,
      expect.anything(),
    );
  });
});
