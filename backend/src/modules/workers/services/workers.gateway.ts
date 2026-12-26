import { forwardRef, Inject, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { TaskStatus } from '@prisma/client';
import { Server, Socket } from 'socket.io';
import { buildCorsOriginValidator } from '../../../core/config/cors.config';
import {
  WORKERS_CONNECTED,
  WORKERS_DISCONNECT,
} from '../../tasks/events/task.events';
import {
  TasksService,
  type TaskCompletionPayload,
} from '../../tasks/services/tasks.service';
import { TaskScheduler } from './task.scheduler';
import { WorkersService, type HeartbeatEventPayload } from './workers.service';

interface TaskOfferDecisionPayload {
  task_id?: string;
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
}

/**
 * WebSocket шлюз для взаимодействия с вычислительными узлами (воркерами).
 * Обеспечивает получение данных о состоянии узлов и отправку задач.
 */
@WebSocketGateway({
  cors: {
    origin: buildCorsOriginValidator(),
  },
  namespace: 'ws/node',
  pingTimeout: 600_000, // 10 минут
  pingInterval: 25_000, // 25 сек
  maxHttpBufferSize: 100 * 1024 * 1024, // 100MB для больших результатов транскрибации
})
export class WorkersGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WorkersGateway.name);
  private readonly connections = new Map<string, string>(); // socket.id -> nodeId

  constructor(
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    private readonly tasksService: TasksService,
    @Inject(forwardRef(() => TaskScheduler))
    private readonly taskScheduler: TaskScheduler,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit() {
    // При старте бэкенда восстанавливаем задачи, которые могли зависнуть
    // (например, бэк упал, воркеры отвалились или перезапустились).
    // На этом этапе активных соединений ещё нет, поэтому onlineNodeIds будет [].
    await this.tasksService.recoverStuckTasks([]);
  }

  /**
   * Возвращает nodeId всех воркеров, у которых сейчас открыто WebSocket-соединение.
   * Используется, чтобы не назначать задачи «призрачным» нодам (в БД ONLINE, но отключённым).
   */
  getConnectedNodeIds(): string[] {
    return [...new Set(this.connections.values())];
  }

  /**
   * Вызывается при подключении нового воркера.
   */
  async handleConnection(client: Socket) {
    const token =
      client.handshake.query.token || client.handshake.headers['x-node-token'];
    const nodeId = client.handshake.query.nodeId as string;

    // Проверка авторизации воркера
    if (token !== this.config.get('NODE_TOKEN')) {
      this.logger.warn(`Попытка неавторизованного подключения: ${client.id}`);
      client.disconnect();
      return;
    }

    if (!nodeId) {
      this.logger.warn(`Подключение без nodeId: ${client.id}`);
      client.disconnect();
      return;
    }

    this.connections.set(client.id, nodeId);
    await client.join(`node_${nodeId}`);
    await this.workersService.setNodeOnline(nodeId);

    // Сбрасываем в PENDING задачи, назначенные «призрачным» нодам (нет в текущем списке подключённых)
    await this.tasksService.resetTasksAssignedToDisconnectedNodes(
      this.getConnectedNodeIds(),
    );
    this.eventEmitter.emit(WORKERS_CONNECTED);

    this.logger.log(`Воркер ${nodeId} подключен (${client.id})`);
  }

  /**
   * Вызывается при отключении воркера.
   */
  async handleDisconnect(client: Socket) {
    const nodeId = this.connections.get(client.id);
    if (nodeId) {
      await this.workersService.setNodeOffline(nodeId);
      await this.tasksService.resetTasksAssignedToNode(nodeId);
      await client.leave(`node_${nodeId}`);
      this.connections.delete(client.id);
      this.eventEmitter.emit(WORKERS_DISCONNECT, { nodeId });
      this.logger.log(`Воркер ${nodeId} отключен`);
    }
  }

  /**
   * Обработчик heartbeat от воркера. Обновляет информацию о ресурсах.
   */
  @SubscribeMessage('heartbeat')
  async handleHeartbeat(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: HeartbeatEventPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    if (nodeId) {
      await this.workersService.updateHeartbeat(nodeId, data);
      return { ok: true };
    }
  }

  @SubscribeMessage('task_accept')
  async handleTaskAccept(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TaskOfferDecisionPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    if (nodeId && data?.task_id != null) {
      await this.taskScheduler.acceptOffer(data.task_id, nodeId);
      return { ok: true };
    }
  }

  @SubscribeMessage('task_reject')
  handleTaskReject(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TaskOfferDecisionPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    if (nodeId && data?.task_id != null) {
      this.taskScheduler.rejectOffer(data.task_id);
      return { ok: true };
    }
  }

  /**
   * Обработчик прогресса выполнения задачи.
   */
  @SubscribeMessage('task_progress')
  async handleTaskProgress(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TaskProgressPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.debug(`Прогресс задачи от ${nodeId}: ${JSON.stringify(data)}`);

    if (data?.task_id && data.progress_pct !== undefined) {
      await this.tasksService.updateProgress(
        data.task_id,
        data.progress_pct,
        data.stage,
        data.duration_seconds,
      );
    }
  }

  /**
   * Обработчик успешного завершения задачи.
   * Идемпотентность: принимаем результат только если задача в статусе PROCESSING (поздний результат после реконнекта).
   */
  @SubscribeMessage('task_result')
  async handleTaskResult(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TaskCompletionPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.log(`Результаты задачи от ${nodeId}: ${data?.task_id}`);

    if (!data?.task_id) return { ok: false, error: 'no task_id' };

    const taskMeta = await this.tasksService.getTaskStatus(data.task_id);
    if (!taskMeta) {
      this.logger.warn(`task_result: задача ${data.task_id} не найдена`);
      return { ok: false, error: 'task not found' };
    }
    if (taskMeta.status !== TaskStatus.PROCESSING) {
      this.logger.debug(
        `task_result: задача ${data.task_id} уже в статусе ${taskMeta.status}, пропуск (идемпотентность)`,
      );
      return { ok: true, task_id: data.task_id, skipped: true };
    }

    await this.tasksService.completeTask(data.task_id, data);
    return { ok: true, task_id: data.task_id };
  }

  /**
   * Обработчик ошибки выполнения задачи.
   * Идемпотентность: принимаем только если задача в статусе PROCESSING.
   */
  @SubscribeMessage('task_failed')
  async handleTaskFailed(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TaskFailedPayload,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.error(
      `Ошибка задачи от ${nodeId}: ${data?.task_id} - ${data?.error}`,
    );

    if (!data?.task_id) return { ok: false, error: 'no task_id' };

    const taskMeta = await this.tasksService.getTaskStatus(data.task_id);
    if (!taskMeta) {
      this.logger.warn(`task_failed: задача ${data.task_id} не найдена`);
      return { ok: false, error: 'task not found' };
    }
    if (taskMeta.status !== TaskStatus.PROCESSING) {
      this.logger.debug(
        `task_failed: задача ${data.task_id} уже в статусе ${taskMeta.status}, пропуск (идемпотентность)`,
      );
      return { ok: true, task_id: data.task_id, skipped: true };
    }

    await this.tasksService.failTask(
      data.task_id,
      data.error ?? 'Unknown worker error',
    );
    return { ok: true, task_id: data.task_id };
  }
}
