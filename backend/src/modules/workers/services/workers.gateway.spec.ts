import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { TaskStatus } from '@prisma/client';
import { EventEmitter } from 'events';
import type { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import { TasksService } from '../../tasks/services/tasks.service';
import { TaskScheduler } from './task.scheduler';
import { WorkersGateway } from './workers.gateway';
import { WorkersService } from './workers.service';

interface MockWsClient extends EventEmitter {
  readyState: number;
  close: jest.Mock<void, [number?, string?]>;
  send: jest.Mock<void, [string]>;
  ping: jest.Mock<void, []>;
  terminate: jest.Mock<void, []>;
}

function createMockSocket(): MockWsClient {
  const emitter = new EventEmitter() as MockWsClient;
  emitter.readyState = WebSocket.OPEN;
  emitter.close = jest.fn<void, [number?, string?]>();
  emitter.send = jest.fn<void, [string]>();
  emitter.ping = jest.fn<void, []>();
  emitter.terminate = jest.fn<void, []>();
  return emitter;
}

describe('WorkersGateway', () => {
  let gateway: WorkersGateway;
  let workersServiceMock: {
    setNodeOnline: jest.Mock;
    setNodeOffline: jest.Mock;
    registerWorker: jest.Mock;
    updateHeartbeat: jest.Mock;
    decrementActiveJobs: jest.Mock;
    emitWorkersUpdated: jest.Mock;
  };
  let tasksServiceMock: {
    recoverStuckTasks: jest.Mock;
    resetTasksAssignedToDisconnectedNodes: jest.Mock;
    resetTasksAssignedToNode: jest.Mock;
    updateProgress: jest.Mock;
    getTaskStatus: jest.Mock;
    completeTask: jest.Mock;
    failTask: jest.Mock;
  };
  let taskSchedulerMock: {
    acceptOffer: jest.Mock;
    rejectOffer: jest.Mock;
  };
  let eventEmitterMock: { emit: jest.Mock };

  beforeEach(async () => {
    workersServiceMock = {
      setNodeOnline: jest.fn().mockResolvedValue(undefined),
      setNodeOffline: jest.fn().mockResolvedValue(undefined),
      registerWorker: jest.fn().mockResolvedValue(undefined),
      updateHeartbeat: jest.fn().mockResolvedValue(undefined),
      decrementActiveJobs: jest.fn().mockResolvedValue(undefined),
      emitWorkersUpdated: jest.fn().mockResolvedValue(undefined),
    };
    tasksServiceMock = {
      recoverStuckTasks: jest.fn().mockResolvedValue({ count: 0 }),
      resetTasksAssignedToDisconnectedNodes: jest
        .fn()
        .mockResolvedValue({ count: 0 }),
      resetTasksAssignedToNode: jest.fn().mockResolvedValue({ count: 0 }),
      updateProgress: jest.fn().mockResolvedValue(undefined),
      getTaskStatus: jest.fn(),
      completeTask: jest.fn().mockResolvedValue(undefined),
      failTask: jest.fn().mockResolvedValue(undefined),
    };
    taskSchedulerMock = {
      acceptOffer: jest.fn().mockResolvedValue(true),
      rejectOffer: jest.fn(),
    };
    eventEmitterMock = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkersGateway,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'NODE_TOKEN' ? 'super-secret-node-token' : undefined,
            ),
          },
        },
        { provide: WorkersService, useValue: workersServiceMock },
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: TaskScheduler, useValue: taskSchedulerMock },
        { provide: EventEmitter2, useValue: eventEmitterMock },
      ],
    }).compile();

    gateway = module.get<WorkersGateway>(WorkersGateway);
  });

  afterEach(() => {
    gateway.onModuleDestroy();
  });

  it('rejects connections with missing or invalid Bearer token (4001)', async () => {
    const client = createMockSocket();
    const req = {
      url: '/ws/node?token=super-secret-node-token&nodeId=worker-1',
      headers: { 'x-node-id': 'worker-1' },
    } as unknown as IncomingMessage;

    await gateway.handleConnection(client as unknown as WebSocket, req);

    expect(client.close).toHaveBeenCalledWith(4001, 'Unauthorized');
    expect(workersServiceMock.setNodeOnline).not.toHaveBeenCalled();
  });

  it('rejects connections with invalid X-Node-Id header (4000)', async () => {
    const client = createMockSocket();
    const req = {
      headers: {
        authorization: 'Bearer super-secret-node-token',
        'x-node-id': '../bad node',
      },
    } as unknown as IncomingMessage;

    await gateway.handleConnection(client as unknown as WebSocket, req);

    expect(client.close).toHaveBeenCalledWith(4000, 'Invalid node id');
    expect(workersServiceMock.setNodeOnline).not.toHaveBeenCalled();
  });

  it('keeps node ONLINE on multi-socket disconnect until the last socket closes', async () => {
    const socket1 = createMockSocket();
    const socket2 = createMockSocket();
    const req = {
      headers: {
        authorization: 'Bearer super-secret-node-token',
        'x-node-id': 'worker-1',
      },
    } as unknown as IncomingMessage;

    await gateway.handleConnection(socket1 as unknown as WebSocket, req);
    expect(workersServiceMock.setNodeOnline).toHaveBeenNthCalledWith(
      1,
      'worker-1',
      { preserveActiveJobs: false },
    );

    await gateway.handleConnection(socket2 as unknown as WebSocket, req);
    expect(workersServiceMock.setNodeOnline).toHaveBeenNthCalledWith(
      2,
      'worker-1',
      { preserveActiveJobs: true },
    );
    expect(gateway.getConnectedNodeIds()).toEqual(['worker-1']);

    await gateway.handleDisconnect(socket1 as unknown as WebSocket);
    expect(workersServiceMock.setNodeOffline).not.toHaveBeenCalled();
    expect(tasksServiceMock.resetTasksAssignedToNode).not.toHaveBeenCalled();
    expect(gateway.getConnectedNodeIds()).toEqual(['worker-1']);

    await gateway.handleDisconnect(socket2 as unknown as WebSocket);
    expect(workersServiceMock.setNodeOffline).toHaveBeenCalledWith('worker-1');
    expect(tasksServiceMock.resetTasksAssignedToNode).toHaveBeenCalledWith(
      'worker-1',
    );
    expect(gateway.getConnectedNodeIds()).toEqual([]);
  });

  it('parses JSON envelope for worker_register and replies with worker_ack', async () => {
    const client = createMockSocket();
    const req = {
      headers: {
        authorization: 'Bearer super-secret-node-token',
        'x-node-id': 'worker-1',
      },
    } as unknown as IncomingMessage;

    await gateway.handleConnection(client as unknown as WebSocket, req);
    await gateway.handleRawMessage(
      client as unknown as WebSocket,
      JSON.stringify({
        event: 'worker_register',
        data: {
          node_id: 'worker-1',
          version: '2.0.0-go',
          capabilities: { engine: 'sherpa-onnx', diarization: false },
        },
      }),
    );

    expect(workersServiceMock.registerWorker).toHaveBeenCalledWith(
      'worker-1',
      expect.objectContaining({ version: '2.0.0-go' }),
    );
    expect(client.send).toHaveBeenCalledTimes(1);
    const ackRaw = client.send.mock.calls[0][0];
    const ack = JSON.parse(ackRaw) as {
      event: string;
      data: { node_id: string; accepted: boolean };
    };
    expect(ack.event).toBe('worker_ack');
    expect(ack.data.node_id).toBe('worker-1');
    expect(ack.data.accepted).toBe(true);
  });

  it('skips task_result when assignedNodeId differs and sends task_ack(skipped=true)', async () => {
    const client = createMockSocket();
    const req = {
      headers: {
        authorization: 'Bearer super-secret-node-token',
        'x-node-id': 'worker-1',
      },
    } as unknown as IncomingMessage;
    await gateway.handleConnection(client as unknown as WebSocket, req);

    tasksServiceMock.getTaskStatus.mockResolvedValueOnce({
      status: TaskStatus.PROCESSING,
      assignedNodeId: 'worker-2',
    });

    await gateway.handleRawMessage(
      client as unknown as WebSocket,
      JSON.stringify({
        event: 'task_result',
        data: { task_id: 'task-99', transcript_text: 'late' },
      }),
    );

    expect(tasksServiceMock.completeTask).not.toHaveBeenCalled();
    const ackRaw = client.send.mock.calls[0][0];
    const ack = JSON.parse(ackRaw) as {
      event: string;
      data: { task_id: string; ok: boolean; skipped: boolean };
    };
    expect(ack).toEqual({
      event: 'task_ack',
      data: { task_id: 'task-99', ok: true, skipped: true },
    });
  });

  it('sendToNode sends JSON envelope to connected node', async () => {
    const client = createMockSocket();
    const req = {
      headers: {
        authorization: 'Bearer super-secret-node-token',
        'x-node-id': 'worker-1',
      },
    } as unknown as IncomingMessage;
    await gateway.handleConnection(client as unknown as WebSocket, req);

    const ok = gateway.sendToNode('worker-1', 'task_offer', {
      task_id: 't1',
    });

    expect(ok).toBe(true);
    expect(client.send).toHaveBeenCalledWith(
      JSON.stringify({ event: 'task_offer', data: { task_id: 't1' } }),
    );
  });
});
