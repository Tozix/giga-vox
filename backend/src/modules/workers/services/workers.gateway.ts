import { forwardRef, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { TasksService } from '../../tasks/services/tasks.service';
import { WorkersService } from './workers.service';

/**
 * WebSocket шлюз для взаимодействия с вычислительными узлами (воркерами).
 * Обеспечивает получение данных о состоянии узлов и отправку задач.
 */
@WebSocketGateway({
  cors: {
    origin: '*',
  },
  namespace: 'ws/node',
})
export class WorkersGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WorkersGateway.name);
  private readonly connections = new Map<string, string>(); // socket.id -> nodeId

  constructor(
    private readonly config: ConfigService,
    private readonly workersService: WorkersService,
    @Inject(forwardRef(() => TasksService))
    private readonly tasksService: TasksService,
  ) {}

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

    this.logger.log(`Воркер ${nodeId} подключен (${client.id})`);
  }

  /**
   * Вызывается при отключении воркера.
   */
  async handleDisconnect(client: Socket) {
    const nodeId = this.connections.get(client.id);
    if (nodeId) {
      await this.workersService.setNodeOffline(nodeId);
      await client.leave(`node_${nodeId}`);
      this.connections.delete(client.id);
      this.logger.log(`Воркер ${nodeId} отключен`);
    }
  }

  /**
   * Обработчик heartbeat от воркера. Обновляет информацию о ресурсах.
   */
  @SubscribeMessage('heartbeat')
  async handleHeartbeat(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: any,
  ) {
    const nodeId = this.connections.get(client.id);
    if (nodeId) {
      await this.workersService.updateHeartbeat(nodeId, data);
      return { ok: true };
    }
  }

  /**
   * Обработчик прогресса выполнения задачи.
   */
  @SubscribeMessage('task_progress')
  async handleTaskProgress(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: any,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.debug(`Прогресс задачи от ${nodeId}: ${JSON.stringify(data)}`);

    if (data.task_id && data.progress_pct !== undefined) {
      await this.tasksService.updateProgress(
        data.task_id,
        data.progress_pct,
        data.stage,
      );
    }
  }

  /**
   * Обработчик успешного завершения задачи.
   */
  @SubscribeMessage('task_result')
  async handleTaskResult(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: any,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.log(`Результаты задачи от ${nodeId}: ${data.task_id}`);

    if (data.task_id) {
      await this.tasksService.completeTask(data.task_id, data);

      if (nodeId) {
        await this.workersService.decrementActiveJobs(nodeId);
      }
    }
  }

  /**
   * Обработчик ошибки выполнения задачи.
   */
  @SubscribeMessage('task_failed')
  async handleTaskFailed(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: any,
  ) {
    const nodeId = this.connections.get(client.id);
    this.logger.error(
      `Ошибка задачи от ${nodeId}: ${data.task_id} - ${data.error}`,
    );

    if (data.task_id) {
      await this.tasksService.failTask(data.task_id, data.error);

      if (nodeId) {
        await this.workersService.decrementActiveJobs(nodeId);
      }
    }
  }
}
