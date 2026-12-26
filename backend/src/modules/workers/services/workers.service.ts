import { Injectable, Logger } from '@nestjs/common';
import { NodeStatus } from '@prisma/client';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { CreateWorkerDto } from '../models/create-worker.dto';

/** Состояние ноды из последнего heartbeat (in-memory для мониторинга). */
export interface NodeStateSnapshot {
  nodeId: string;
  activeJobs: number;
  runningTaskIds: string[];
  lastSeenAt: Date;
  maxQueue: number;
}

export interface WorkerResourcesPayload {
  active_jobs?: number;
  activeJobs?: number;
  max_queue?: number;
  maxQueue?: number;
  cpu_cores?: number;
  capacityCpu?: number;
  cpuCores?: number;
  mem_total_mb?: number;
  capacityMemMb?: number;
  memTotalMb?: number;
  [key: string]: unknown;
}

export interface HeartbeatEventPayload {
  resources?: WorkerResourcesPayload;
  running_tasks?: string[];
  [key: string]: unknown;
}

/**
 * Сервис для управления вычислительными узлами (воркерами)
 */
@Injectable()
export class WorkersService {
  private readonly logger = new Logger(WorkersService.name);
  /** Кэш состояния нод из heartbeat для мониторинга очереди */
  private readonly nodeStateCache = new Map<string, NodeStateSnapshot>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Регистрирует новый воркер или обновляет статус существующего в онлайн
   */
  async setNodeOnline(nodeId: string) {
    return this.prisma.workerNode.upsert({
      where: { nodeId },
      update: {
        status: NodeStatus.ONLINE,
        lastSeenAt: new Date(),
        activeJobs: 0,
      },
      create: {
        nodeId,
        status: NodeStatus.ONLINE,
        lastSeenAt: new Date(),
        activeJobs: 0,
      },
    });
  }

  /**
   * Устанавливает статус воркера в оффлайн
   */
  async setNodeOffline(nodeId: string) {
    this.nodeStateCache.delete(nodeId);
    return this.prisma.workerNode.updateMany({
      where: { nodeId },
      data: {
        status: NodeStatus.OFFLINE,
      },
    });
  }

  /**
   * Обновляет пульс (heartbeat) воркера с данными о ресурсах.
   * Воркер (Python) присылает snake_case: active_jobs, max_queue, cpu_cores, mem_total_mb.
   */
  async updateHeartbeat(nodeId: string, data?: HeartbeatEventPayload) {
    const resources = data?.resources ?? {};
    const activeJobs = resources.active_jobs ?? resources.activeJobs ?? 0;
    const maxQueue = resources.max_queue ?? resources.maxQueue ?? 4;
    const capacityCpu =
      resources.cpu_cores ?? resources.capacityCpu ?? resources.cpuCores;
    const capacityMemMb =
      resources.mem_total_mb ?? resources.capacityMemMb ?? resources.memTotalMb;

    return this.prisma.workerNode
      .update({
        where: { nodeId },
        data: {
          lastSeenAt: new Date(),
          activeJobs: Number(activeJobs),
          maxQueue: Number(maxQueue),
          capacityCpu: capacityCpu != null ? Number(capacityCpu) : undefined,
          capacityMemMb:
            capacityMemMb != null ? Number(capacityMemMb) : undefined,
        },
      })
      .then((node) => {
        const runningTaskIds = Array.isArray(data?.running_tasks)
          ? data.running_tasks
          : [];
        this.nodeStateCache.set(nodeId, {
          nodeId,
          activeJobs: node.activeJobs,
          runningTaskIds,
          lastSeenAt: node.lastSeenAt ?? new Date(),
          maxQueue: node.maxQueue,
        });
        return node;
      });
  }

  /**
   * Ручное создание записи о воркере
   */
  async create(dto: CreateWorkerDto) {
    return this.prisma.workerNode.create({
      data: {
        nodeId: dto.nodeId,
        status: dto.status,
        version: dto.version,
        capacityCpu: dto.capacityCpu,
        capacityMemMb: dto.capacityMemMb,
        maxQueue: dto.maxQueue,
      },
    });
  }

  /**
   * Возвращает пагинированный список всех узлов
   */
  async getAllNodes(filters: FiltersDto = {}) {
    const { page = 1, limit = 10, search } = filters;
    const skip = (page - 1) * limit;
    const where = search
      ? {
          OR: [
            { nodeId: { contains: search, mode: 'insensitive' as const } },
            { version: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};
    const [nodes, total] = await Promise.all([
      this.prisma.workerNode.findMany({
        where,
        skip,
        take: limit,
        orderBy: { registeredAt: 'desc' },
      }),
      this.prisma.workerNode.count({ where }),
    ]);
    return { nodes, total };
  }

  /**
   * Находит наиболее подходящий (наименее загруженный) доступный воркер.
   * Если передан connectedNodeIds, учитываются только ноды с активным WebSocket-соединением.
   */
  async findAvailableNode(connectedNodeIds?: string[]) {
    const nodes = await this.prisma.workerNode.findMany({
      where: { status: NodeStatus.ONLINE },
      orderBy: [{ activeJobs: 'asc' }, { lastSeenAt: 'desc' }],
    });
    const filtered =
      connectedNodeIds && connectedNodeIds.length > 0
        ? nodes.filter((n) => connectedNodeIds.includes(n.nodeId))
        : nodes;
    const available = filtered.find((n) => n.activeJobs < n.maxQueue);
    return available ?? null;
  }

  /**
   * Увеличивает счетчик активных задач на узле
   */
  async incrementActiveJobs(nodeId: string) {
    return this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        activeJobs: {
          increment: 1,
        },
      },
    });
  }

  /**
   * Уменьшает счетчик активных задач на узле
   */
  async decrementActiveJobs(nodeId: string) {
    const node = await this.prisma.workerNode.findUnique({
      where: { nodeId },
    });

    if (!node || node.activeJobs <= 0) {
      return;
    }

    return this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        activeJobs: {
          decrement: 1,
        },
      },
    });
  }

  /**
   * Возвращает список всех онлайн воркеров
   */
  async getOnlineNodes() {
    return this.prisma.workerNode.findMany({
      where: { status: NodeStatus.ONLINE },
      select: { nodeId: true },
    });
  }

  /**
   * Состояние очереди воркеров из последних heartbeat (для мониторинга).
   */
  getNodeStatesForMonitoring(): NodeStateSnapshot[] {
    return Array.from(this.nodeStateCache.values());
  }
}
