import {
  forwardRef,
  Inject,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { TaskStatus } from '@prisma/client';
import type { IncomingMessage } from 'http';
import { WebSocket, type RawData, type WebSocketServer as WsServer } from 'ws';
import {
  extractBearerToken,
  timingSafeCompare,
} from '../../../core/utils/crypto.util';
import {
  WORKERS_CONNECTED,
  WORKERS_DISCONNECT,
} from '../../tasks/events/task.events';
import {
  TasksService,
  type TaskCompletionPayload,
} from '../../tasks/services/tasks.service';
import { TaskScheduler } from './task.scheduler';
import {
  WorkersService,
  type HeartbeatEventPayload,
  type WorkerRegisterPayload,
} from './workers.service';

const NODE_ID_REGEX = /^[a-zA-Z0-9._-]{1,128}$/;
const MAX_WS_PAYLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB
const WS_PING_INTERVAL_MS = 25_000;
const MAX_MISSED_PONGS = 2;

interface SocketMeta {
  nodeId: string;
  isAlive: boolean;
  missedPongs: number;
}

interface WsEnvelope {
  event: string;
  data: Record<string, unknown>;
}

interface TaskOfferDecisionPayload {
  task_id?: string;
  reason?: string;
}

interface TaskProgressPayload {
  task_id?: string;
  progress_pct?: number;
  stage?: string;
  duration_seconds?: number;
}

interface TaskFailedPayload {
  task_id?: string;
  error?: string;
  code?: string;
  retryable?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawDataToString(raw: RawData): string {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Buffer.isBuffer(raw)) {
    return raw.toString('utf8');
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString('utf8');
  }
  return Buffer.from(raw).toString('utf8');
}

/**
 * Чистый WebSocket-шлюз (/ws/node) для взаимодействия с вычислительными узлами (воркерами).
 * Использует JSON-конверт { event, data }, нативный ping/pong и Bearer-авторизацию в заголовках.
 */
@WebSocketGateway({
  path: '/ws/node',
  maxPayload: MAX_WS_PAYLOAD_BYTES,
})
export class WorkersGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  @WebSocketServer()
  server!: WsServer;

  private readonly logger = new Logger(WorkersGateway.name);
  private readonly nodeSockets = new Map<string, Set<WebSocket>>();
  private readonly socketMeta = new WeakMap<WebSocket, SocketMeta>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    @Inject(forwardRef(() => TasksService))
    private readonly tasksService: TasksService,
    @Inject(forwardRef(() => TaskScheduler))
    private readonly taskScheduler: TaskScheduler,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.tasksService.recoverStuckTasks([]);
  }

  afterInit(): void {
    this.startPingLoop();
  }

  onModuleDestroy(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer) {
      return;
    }
    this.pingTimer = setInterval(() => {
      this.pingAllSockets();
    }, WS_PING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  /**
   * Отправляет WS ping всем активным сокетам и закрывает зависшие соединения.
   */
  pingAllSockets(): void {
    for (const sockets of this.nodeSockets.values()) {
      for (const socket of sockets) {
        const meta = this.socketMeta.get(socket);
        if (!meta) {
          continue;
        }
        if (meta.missedPongs >= MAX_MISSED_PONGS) {
          this.logger.warn(
            `Сокет воркера ${meta.nodeId} не отвечает на ping (${meta.missedPongs} промахов), разрываем соединение`,
          );
          socket.terminate();
          continue;
        }
        meta.missedPongs += 1;
        meta.isAlive = false;
        if (socket.readyState === WebSocket.OPEN) {
          socket.ping();
        }
      }
    }
  }

  /**
   * Возвращает nodeId всех воркеров с хотя бы одним открытым WebSocket-соединением.
   */
  getConnectedNodeIds(): string[] {
    const ids: string[] = [];
    for (const [nodeId, sockets] of this.nodeSockets.entries()) {
      if (sockets.size > 0) {
        ids.push(nodeId);
      }
    }
    return ids;
  }

  /**
   * Отправляет JSON-конверт { event, data } на конкретный сокет.
   */
  sendToSocket<T>(socket: WebSocket, event: string, data: T): boolean {
    if (socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(JSON.stringify({ event, data }));
    return true;
  }

  /**
   * Отправляет JSON-конверт { event, data } подключённому воркеру по nodeId.
   * При нескольких сокетах одной ноды выбирает последний открытый сокет.
   */
  sendToNode<T>(nodeId: string, event: string, data: T): boolean {
    const sockets = this.nodeSockets.get(nodeId);
    if (!sockets || sockets.size === 0) {
      return false;
    }

    const candidates = Array.from(sockets).reverse();
    for (const socket of candidates) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ event, data }));
        return true;
      }
    }
    return false;
  }

  /**
   * Вызывается при подключении нового WebSocket-клиента к /ws/node.
   * Авторизация строго по заголовкам Authorization: Bearer <NODE_TOKEN> и X-Node-Id.
   */
  async handleConnection(
    client: WebSocket,
    req?: IncomingMessage,
  ): Promise<void> {
    const expectedToken = this.config.get<string>('NODE_TOKEN');
    const providedToken = extractBearerToken(req?.headers?.authorization);

    if (!timingSafeCompare(providedToken, expectedToken)) {
      this.logger.warn(
        'Отклонено неавторизованное WebSocket-подключение к /ws/node',
      );
      client.close(4001, 'Unauthorized');
      return;
    }

    const rawNodeId = req?.headers?.['x-node-id'];
    const nodeId = typeof rawNodeId === 'string' ? rawNodeId.trim() : '';

    if (!NODE_ID_REGEX.test(nodeId)) {
      this.logger.warn(
        `Отклонено WebSocket-подключение с некорректным X-Node-Id: "${nodeId}"`,
      );
      client.close(4000, 'Invalid node id');
      return;
    }

    let sockets = this.nodeSockets.get(nodeId);
    const wasAlreadyConnected = Boolean(sockets && sockets.size > 0);
    if (!sockets) {
      sockets = new Set<WebSocket>();
      this.nodeSockets.set(nodeId, sockets);
    }
    sockets.add(client);
    this.socketMeta.set(client, { nodeId, isAlive: true, missedPongs: 0 });

    client.on('pong', () => {
      const meta = this.socketMeta.get(client);
      if (meta) {
        meta.isAlive = true;
        meta.missedPongs = 0;
      }
    });

    client.on('message', (raw: RawData) => {
      void this.handleRawMessage(client, raw);
    });

    await this.workersService.setNodeOnline(nodeId, {
      preserveActiveJobs: wasAlreadyConnected,
    });
    await this.tasksService.resetTasksAssignedToDisconnectedNodes(
      this.getConnectedNodeIds(),
    );
    this.eventEmitter.emit(WORKERS_CONNECTED);

    this.logger.log(
      `Воркер ${nodeId} подключен (активных сокетов ноды: ${sockets.size})`,
    );
  }

  /**
   * Мультисокет-безопасное отключение: переводит ноду в OFFLINE и сбрасывает задачи
   * ТОЛЬКО когда закрыт последний сокет этой ноды.
   */
  async handleDisconnect(client: WebSocket): Promise<void> {
    const meta = this.socketMeta.get(client);
    if (!meta) {
      return;
    }

    this.socketMeta.delete(client);
    const sockets = this.nodeSockets.get(meta.nodeId);
    if (sockets) {
      sockets.delete(client);
      if (sockets.size > 0) {
        this.logger.log(
          `Закрыт старый сокет воркера ${meta.nodeId}, остаётся активных: ${sockets.size}`,
        );
        return;
      }
      this.nodeSockets.delete(meta.nodeId);
    }

    await this.workersService.setNodeOffline(meta.nodeId);
    await this.tasksService.resetTasksAssignedToNode(meta.nodeId);
    this.eventEmitter.emit(WORKERS_DISCONNECT, { nodeId: meta.nodeId });
    this.logger.log(`Воркер ${meta.nodeId} отключен (последний сокет закрыт)`);
  }

  /**
   * Парсит JSON-конверт { event, data } из входящего WS-фрейма.
   */
  async handleRawMessage(client: WebSocket, raw: RawData): Promise<void> {
    const meta = this.socketMeta.get(client);
    if (!meta) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDataToString(raw));
    } catch {
      this.logger.warn(
        `Некорректный JSON от воркера ${meta.nodeId}, сообщение проигнорировано`,
      );
      return;
    }

    if (!isRecord(parsed) || typeof parsed.event !== 'string') {
      this.logger.warn(
        `Некорректный конверт WS от воркера ${meta.nodeId}: отсутствует поле event`,
      );
      return;
    }

    const envelope: WsEnvelope = {
      event: parsed.event,
      data: isRecord(parsed.data) ? parsed.data : {},
    };

    try {
      await this.dispatchEnvelope(client, meta.nodeId, envelope);
    } catch (error: unknown) {
      this.logger.error(
        `Ошибка обработки события ${envelope.event} от воркера ${meta.nodeId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async dispatchEnvelope(
    client: WebSocket,
    nodeId: string,
    envelope: WsEnvelope,
  ): Promise<void> {
    switch (envelope.event) {
      case 'worker_register':
        await this.handleWorkerRegister(client, nodeId, envelope.data);
        break;
      case 'heartbeat':
        await this.handleHeartbeat(nodeId, envelope.data);
        break;
      case 'task_accept':
        await this.handleTaskAccept(nodeId, envelope.data);
        break;
      case 'task_reject':
        this.handleTaskReject(nodeId, envelope.data);
        break;
      case 'task_progress':
        await this.handleTaskProgress(nodeId, envelope.data);
        break;
      case 'task_result':
        await this.handleTaskResult(client, nodeId, envelope.data);
        break;
      case 'task_failed':
        await this.handleTaskFailed(client, nodeId, envelope.data);
        break;
      default:
        this.logger.debug(
          `Неизвестное событие WS "${envelope.event}" от воркера ${nodeId}`,
        );
    }
  }

  private async handleWorkerRegister(
    client: WebSocket,
    nodeId: string,
    data: WorkerRegisterPayload,
  ): Promise<void> {
    await this.workersService.registerWorker(nodeId, data);
    this.sendToSocket(client, 'worker_ack', {
      node_id: nodeId,
      accepted: true,
      server_time: new Date().toISOString(),
    });
    this.eventEmitter.emit(WORKERS_CONNECTED);
    this.logger.log(
      `Воркер ${nodeId} зарегистрирован (version=${data.version ?? 'unknown'})`,
    );
  }

  private async handleHeartbeat(
    nodeId: string,
    data: HeartbeatEventPayload,
  ): Promise<void> {
    await this.workersService.updateHeartbeat(nodeId, data);
  }

  private async handleTaskAccept(
    nodeId: string,
    data: TaskOfferDecisionPayload,
  ): Promise<void> {
    if (typeof data.task_id === 'string' && data.task_id.length > 0) {
      await this.taskScheduler.acceptOffer(data.task_id, nodeId);
    }
  }

  private handleTaskReject(
    nodeId: string,
    data: TaskOfferDecisionPayload,
  ): void {
    if (typeof data.task_id === 'string' && data.task_id.length > 0) {
      this.taskScheduler.rejectOffer(data.task_id, nodeId, data.reason);
    }
  }

  private async handleTaskProgress(
    nodeId: string,
    data: TaskProgressPayload,
  ): Promise<void> {
    this.logger.debug(
      `Прогресс задачи от ${nodeId}: task_id=${data.task_id ?? '-'} progress=${data.progress_pct ?? '-'} stage=${data.stage ?? '-'}`,
    );
    if (
      typeof data.task_id === 'string' &&
      data.task_id.length > 0 &&
      typeof data.progress_pct === 'number'
    ) {
      await this.tasksService.updateProgress(
        data.task_id,
        data.progress_pct,
        data.stage,
        data.duration_seconds,
      );
    }
  }

  private async handleTaskResult(
    client: WebSocket,
    nodeId: string,
    data: TaskCompletionPayload,
  ): Promise<void> {
    const taskId = typeof data.task_id === 'string' ? data.task_id : '';
    this.logger.log(`Результаты задачи от ${nodeId}: ${taskId || '-'}`);

    if (!taskId) {
      this.sendToSocket(client, 'task_ack', {
        task_id: '',
        ok: false,
        skipped: false,
      });
      return;
    }

    const taskMeta = await this.tasksService.getTaskStatus(taskId);
    if (!taskMeta) {
      this.logger.warn(`task_result: задача ${taskId} не найдена`);
      this.sendToSocket(client, 'task_ack', {
        task_id: taskId,
        ok: false,
        skipped: false,
      });
      return;
    }

    if (
      taskMeta.status !== TaskStatus.PROCESSING ||
      taskMeta.assignedNodeId !== nodeId
    ) {
      this.logger.debug(
        `task_result: задача ${taskId} (status=${taskMeta.status}, assigned=${taskMeta.assignedNodeId ?? 'null'}, from=${nodeId}) пропущена (идемпотентность)`,
      );
      this.sendToSocket(client, 'task_ack', {
        task_id: taskId,
        ok: true,
        skipped: true,
      });
      return;
    }

    await this.tasksService.completeTask(taskId, data, nodeId);
    await this.workersService.decrementActiveJobs(nodeId);
    await this.workersService.emitWorkersUpdated();
    this.sendToSocket(client, 'task_ack', {
      task_id: taskId,
      ok: true,
      skipped: false,
    });
  }

  private async handleTaskFailed(
    client: WebSocket,
    nodeId: string,
    data: TaskFailedPayload,
  ): Promise<void> {
    const taskId = typeof data.task_id === 'string' ? data.task_id : '';
    this.logger.error(
      `Ошибка задачи от ${nodeId}: ${taskId || '-'} - ${data.error ?? 'Unknown error'}`,
    );

    if (!taskId) {
      this.sendToSocket(client, 'task_ack', {
        task_id: '',
        ok: false,
        skipped: false,
      });
      return;
    }

    const taskMeta = await this.tasksService.getTaskStatus(taskId);
    if (!taskMeta) {
      this.logger.warn(`task_failed: задача ${taskId} не найдена`);
      this.sendToSocket(client, 'task_ack', {
        task_id: taskId,
        ok: false,
        skipped: false,
      });
      return;
    }

    if (
      taskMeta.status !== TaskStatus.PROCESSING ||
      taskMeta.assignedNodeId !== nodeId
    ) {
      this.logger.debug(
        `task_failed: задача ${taskId} (status=${taskMeta.status}, assigned=${taskMeta.assignedNodeId ?? 'null'}, from=${nodeId}) пропущена (идемпотентность)`,
      );
      this.sendToSocket(client, 'task_ack', {
        task_id: taskId,
        ok: true,
        skipped: true,
      });
      return;
    }

    await this.tasksService.failTask(
      taskId,
      data.error ?? 'Unknown worker error',
      nodeId,
    );
    await this.workersService.decrementActiveJobs(nodeId);
    await this.workersService.emitWorkersUpdated();
    this.sendToSocket(client, 'task_ack', {
      task_id: taskId,
      ok: true,
      skipped: false,
    });
  }
}
