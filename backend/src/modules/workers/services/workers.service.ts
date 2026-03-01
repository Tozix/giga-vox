import { Injectable, Logger } from '@nestjs/common';
import { NodeStatus } from '@prisma/client';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { CreateWorkerDto } from '../models/create-worker.dto';

/**
 * Сервис для управления вычислительными узлами (воркерами)
 */
@Injectable()
export class WorkersService {
  private readonly logger = new Logger(WorkersService.name);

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
      },
      create: {
        nodeId,
        status: NodeStatus.ONLINE,
        lastSeenAt: new Date(),
      },
    });
  }

  /**
   * Устанавливает статус воркера в оффлайн
   */
  async setNodeOffline(nodeId: string) {
    return this.prisma.workerNode.updateMany({
      where: { nodeId },
      data: {
        status: NodeStatus.OFFLINE,
      },
    });
  }

  /**
   * Обновляет пульс (heartbeat) воркера с данными о ресурсах
   */
  async updateHeartbeat(nodeId: string, data: any) {
    return this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        lastSeenAt: new Date(),
        activeJobs: data.resources?.activeJobs || 0,
        capacityCpu: data.resources?.cpuCores,
        capacityMemMb: data.resources?.memTotalMb,
        maxQueue: data.resources?.maxQueue,
      },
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
   * Находит наиболее подходящий (наименее загруженный) доступный воркер
   */
  async findAvailableNode() {
    return this.prisma.workerNode.findFirst({
      where: {
        status: NodeStatus.ONLINE,
        activeJobs: {
          lt: this.prisma.workerNode.fields.maxQueue,
        },
      },
      orderBy: [
        { activeJobs: 'asc' }, // Сначала те, у кого меньше задач
        { lastSeenAt: 'desc' }, // Затем самые свежие
      ],
    });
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
}
