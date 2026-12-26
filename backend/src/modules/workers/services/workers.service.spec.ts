import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { NodeStatus } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { WorkersService } from './workers.service';

describe('WorkersService', () => {
  let service: WorkersService;
  let prismaMock: {
    workerNode: {
      findMany: jest.Mock;
      upsert: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  let diarizationFeatureFlag = false;

  beforeEach(async () => {
    diarizationFeatureFlag = false;
    prismaMock = {
      workerNode: {
        findMany: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkersService,
        { provide: PrismaService, useValue: prismaMock },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'app.diarizationFeatureEnabled') {
                return diarizationFeatureFlag;
              }
              return undefined;
            }),
          },
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    service = module.get<WorkersService>(WorkersService);
  });

  it('fixes ghost-node bug: returns null immediately when connectedNodeIds is empty', async () => {
    const node = await service.findAvailableNode([]);
    expect(node).toBeNull();
    expect(prismaMock.workerNode.findMany).not.toHaveBeenCalled();
  });

  it('routes diarization tasks only to workers advertising capabilities.diarization=true', async () => {
    prismaMock.workerNode.findMany.mockResolvedValueOnce([
      {
        nodeId: 'worker-plain',
        status: NodeStatus.ONLINE,
        activeJobs: 0,
        maxQueue: 1,
        capabilities: { diarization: false, models: ['v4_rnnt'] },
      },
      {
        nodeId: 'worker-diar',
        status: NodeStatus.ONLINE,
        activeJobs: 0,
        maxQueue: 1,
        capabilities: { diarization: true, models: ['v4_rnnt'] },
      },
    ]);

    const selected = await service.findAvailableNode(
      ['worker-plain', 'worker-diar'],
      true,
    );
    expect(selected?.nodeId).toBe('worker-diar');
  });

  it('returns null when requiresDiarization=true and no worker supports diarization', async () => {
    prismaMock.workerNode.findMany.mockResolvedValueOnce([
      {
        nodeId: 'worker-plain',
        status: NodeStatus.ONLINE,
        activeJobs: 0,
        maxQueue: 2,
        capabilities: { diarization: false, models: ['v4_rnnt'] },
      },
    ]);

    const selected = await service.findAvailableNode(['worker-plain'], true);
    expect(selected).toBeNull();
  });

  it('reports accurate ClusterCapabilities across feature flag and worker states', async () => {
    // 1. Feature flag disabled, no online workers
    const capsDisabled = await service.getClusterCapabilities([]);
    expect(capsDisabled).toEqual(
      expect.objectContaining({
        onlineWorkers: 0,
        diarizationAvailable: false,
        diarizationFeatureEnabled: false,
        diarizationReason: 'disabled_by_feature_flag',
      }),
    );

    // 2. Feature flag enabled, no online workers
    diarizationFeatureFlag = true;
    const capsNoWorkers = await service.getClusterCapabilities([]);
    expect(capsNoWorkers.diarizationReason).toBe('no_online_workers');

    // 3. Feature flag enabled, online worker without diarization
    prismaMock.workerNode.findMany.mockResolvedValueOnce([
      {
        nodeId: 'worker-1',
        status: NodeStatus.ONLINE,
        activeJobs: 0,
        maxQueue: 2,
        capabilities: {
          diarization: false,
          models: ['v4_rnnt', 'v4_ctc'],
          default_model: 'v4_rnnt',
        },
      },
    ]);
    const capsNoCapable = await service.getClusterCapabilities(['worker-1']);
    expect(capsNoCapable).toEqual({
      onlineWorkers: 1,
      totalSlots: 2,
      availableSlots: 2,
      diarizationAvailable: false,
      diarizationFeatureEnabled: true,
      diarizationReason: 'no_capable_worker',
      models: ['v4_rnnt', 'v4_ctc'],
      defaultModel: 'v4_rnnt',
    });

    // 4. Feature flag enabled, capable online worker
    prismaMock.workerNode.findMany.mockResolvedValueOnce([
      {
        nodeId: 'worker-diar',
        status: NodeStatus.ONLINE,
        activeJobs: 1,
        maxQueue: 2,
        capabilities: {
          diarization: true,
          models: ['v4_rnnt'],
          default_model: 'v4_rnnt',
        },
      },
    ]);
    const capsReady = await service.getClusterCapabilities(['worker-diar']);
    expect(capsReady.diarizationAvailable).toBe(true);
    expect(capsReady.diarizationReason).toBeNull();
    expect(capsReady.availableSlots).toBe(1);
  });

  it('preserves activeJobs on multi-socket reconnect when preserveActiveJobs=true', async () => {
    prismaMock.workerNode.upsert.mockResolvedValueOnce({
      nodeId: 'worker-1',
      status: NodeStatus.ONLINE,
      activeJobs: 0,
      maxQueue: 2,
      lastSeenAt: new Date(),
      version: '2.0.0-go',
      capabilities: null,
    });
    prismaMock.workerNode.findMany.mockResolvedValue([]);

    await service.setNodeOnline('worker-1', { preserveActiveJobs: false });

    prismaMock.workerNode.update.mockResolvedValueOnce({
      nodeId: 'worker-1',
      status: NodeStatus.ONLINE,
      activeJobs: 2,
      maxQueue: 2,
      lastSeenAt: new Date(),
      version: '2.0.0-go',
      capabilities: null,
    });
    await service.updateHeartbeat('worker-1', {
      resources: { active_jobs: 2, max_queue: 2 },
      running_tasks: ['t1', 't2'],
    });

    prismaMock.workerNode.upsert.mockResolvedValueOnce({
      nodeId: 'worker-1',
      status: NodeStatus.ONLINE,
      activeJobs: 2,
      maxQueue: 2,
      lastSeenAt: new Date(),
      version: '2.0.0-go',
      capabilities: null,
    });
    await service.setNodeOnline('worker-1', { preserveActiveJobs: true });

    const secondUpsertCall = prismaMock.workerNode.upsert.mock.calls[1] as [
      { update: Record<string, unknown> },
    ];
    expect(secondUpsertCall[0].update).not.toHaveProperty('activeJobs');

    const snapshot = service
      .getNodeStatesForMonitoring()
      .find((n) => n.nodeId === 'worker-1');
    expect(snapshot?.activeJobs).toBe(2);
    expect(snapshot?.runningTaskIds).toEqual(['t1', 't2']);
  });
});
