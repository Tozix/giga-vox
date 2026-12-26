import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NodeStatus, type Prisma, type WorkerNode } from '@prisma/client';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import {
  SSE_WORKERS_UPDATED,
  type SseWorkersUpdatedData,
} from '../../tasks/events/task.events';
import { DEFAULT_ASR_MODEL } from '../../tasks/models/asr-models';
import { CreateWorkerDto } from '../models/create-worker.dto';
import {
  parseWorkerCapabilities,
  parseWorkerResources,
  type ClusterCapabilitiesDto,
  type ClusterDiarizationReason,
  type WorkerCapabilities,
  type WorkerResources,
} from '../models/worker-capabilities.dto';

/** Состояние ноды из последнего register/heartbeat (in-memory для мониторинга и планирования). */
export interface NodeStateSnapshot {
  nodeId: string;
  activeJobs: number;
  runningTaskIds: string[];
  lastSeenAt: Date;
  maxQueue: number;
  version: string | null;
  capabilities: WorkerCapabilities | null;
  metrics: WorkerResources | null;
}

export interface HeartbeatEventPayload {
  version?: string;
  capabilities?: unknown;
  resources?: unknown;
  running_tasks?: unknown;
}

export interface WorkerRegisterPayload extends HeartbeatEventPayload {
  node_id?: string;
}

export interface EnrichedWorkerNode extends Omit<WorkerNode, 'capabilities'> {
  capabilities: WorkerCapabilities | null;
  metrics: WorkerResources | null;
}

/**
 * Сервис для управления вычислительными узлами (воркерами)
 */
@Injectable()
export class WorkersService implements OnModuleInit {
  private readonly logger = new Logger(WorkersService.name);
  /** Кэш состояния подключённых нод из register/heartbeat */
  private readonly nodeStateCache = new Map<string, NodeStateSnapshot>();
  /** Реестр нод, имеющих активное WebSocket-соединение */
  private readonly onlineNodeIds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit(): Promise<void> {
    // При старте бэкенда активных WS-соединений ещё нет — сбрасываем устаревшие ONLINE-статусы в БД.
    try {
      await this.prisma.workerNode.updateMany({
        where: { status: NodeStatus.ONLINE },
        data: { status: NodeStatus.OFFLINE, activeJobs: 0 },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Не удалось сбросить устаревшие статусы воркеров при старте: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  isDiarizationFeatureEnabled(): boolean {
    const configured = this.config.get<boolean>(
      'app.diarizationFeatureEnabled',
    );
    if (typeof configured === 'boolean') {
      return configured;
    }
    return this.config.get<string>('DIARIZATION_FEATURE_ENABLED') === 'true';
  }

  /**
   * Регистрирует новый воркер или обновляет статус существующего в онлайн.
   * При preserveActiveJobs=true (мультисокетный реконнект уже онлайн-ноды) не сбрасывает activeJobs.
   */
  async setNodeOnline(
    nodeId: string,
    options?: { preserveActiveJobs?: boolean },
  ): Promise<WorkerNode> {
    const preserveActiveJobs = options?.preserveActiveJobs === true;
    this.onlineNodeIds.add(nodeId);
    const now = new Date();
    const node = await this.prisma.workerNode.upsert({
      where: { nodeId },
      update: {
        status: NodeStatus.ONLINE,
        lastSeenAt: now,
        ...(preserveActiveJobs ? {} : { activeJobs: 0 }),
      },
      create: {
        nodeId,
        status: NodeStatus.ONLINE,
        lastSeenAt: now,
        activeJobs: 0,
      },
    });

    const existing = this.nodeStateCache.get(nodeId);
    this.nodeStateCache.set(nodeId, {
      nodeId,
      activeJobs: preserveActiveJobs
        ? (existing?.activeJobs ?? node.activeJobs)
        : node.activeJobs,
      runningTaskIds: existing?.runningTaskIds ?? [],
      lastSeenAt: node.lastSeenAt ?? now,
      maxQueue: node.maxQueue,
      version: node.version ?? existing?.version ?? null,
      capabilities:
        existing?.capabilities ?? parseWorkerCapabilities(node.capabilities),
      metrics: existing?.metrics ?? null,
    });

    await this.emitWorkersUpdated();
    return node;
  }

  /**
   * Сохраняет регистрационные данные воркера (version, capabilities, resources).
   */
  async registerWorker(
    nodeId: string,
    data?: WorkerRegisterPayload,
  ): Promise<WorkerNode> {
    this.onlineNodeIds.add(nodeId);
    const now = new Date();
    const capabilities = parseWorkerCapabilities(data?.capabilities);
    const resources = parseWorkerResources(data?.resources);
    const runningTaskIds = Array.isArray(data?.running_tasks)
      ? data.running_tasks.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [];
    const version =
      typeof data?.version === 'string' && data.version.trim().length > 0
        ? data.version.trim()
        : undefined;

    const activeJobs = resources?.active_jobs ?? 0;
    const maxQueue =
      resources?.max_queue ?? capabilities?.max_concurrent_jobs ?? 1;
    const capacityCpu =
      resources && resources.cpu_cores > 0 ? resources.cpu_cores : undefined;
    const capacityMemMb =
      resources && resources.mem_total_mb > 0
        ? resources.mem_total_mb
        : undefined;

    const capabilitiesJson = capabilities
      ? (capabilities as unknown as Prisma.InputJsonValue)
      : undefined;

    const node = await this.prisma.workerNode.upsert({
      where: { nodeId },
      update: {
        status: NodeStatus.ONLINE,
        lastSeenAt: now,
        activeJobs,
        maxQueue,
        capacityCpu,
        capacityMemMb,
        version,
        ...(capabilitiesJson !== undefined
          ? { capabilities: capabilitiesJson }
          : {}),
      },
      create: {
        nodeId,
        status: NodeStatus.ONLINE,
        lastSeenAt: now,
        activeJobs,
        maxQueue,
        capacityCpu,
        capacityMemMb,
        version,
        capabilities: capabilitiesJson,
      },
    });

    this.nodeStateCache.set(nodeId, {
      nodeId,
      activeJobs: node.activeJobs,
      runningTaskIds,
      lastSeenAt: node.lastSeenAt ?? now,
      maxQueue: node.maxQueue,
      version: node.version ?? version ?? null,
      capabilities: capabilities ?? parseWorkerCapabilities(node.capabilities),
      metrics: resources,
    });

    await this.emitWorkersUpdated();
    return node;
  }

  /**
   * Устанавливает статус воркера в оффлайн
   */
  async setNodeOffline(nodeId: string): Promise<Prisma.BatchPayload> {
    this.onlineNodeIds.delete(nodeId);
    this.nodeStateCache.delete(nodeId);
    const res = await this.prisma.workerNode.updateMany({
      where: { nodeId },
      data: {
        status: NodeStatus.OFFLINE,
        activeJobs: 0,
      },
    });
    await this.emitWorkersUpdated();
    return res;
  }

  /**
   * Обновляет пульс (heartbeat) воркера с данными о ресурсах и capabilities.
   */
  async updateHeartbeat(
    nodeId: string,
    data?: HeartbeatEventPayload,
  ): Promise<WorkerNode> {
    this.onlineNodeIds.add(nodeId);
    const existing = this.nodeStateCache.get(nodeId);
    const parsedCapabilities = parseWorkerCapabilities(data?.capabilities);
    const resources = parseWorkerResources(data?.resources);
    const activeJobs = resources?.active_jobs ?? 0;
    const maxQueue =
      resources?.max_queue ??
      parsedCapabilities?.max_concurrent_jobs ??
      existing?.maxQueue ??
      1;
    const capacityCpu =
      resources && resources.cpu_cores > 0 ? resources.cpu_cores : undefined;
    const capacityMemMb =
      resources && resources.mem_total_mb > 0
        ? resources.mem_total_mb
        : undefined;
    const version =
      typeof data?.version === 'string' && data.version.trim().length > 0
        ? data.version.trim()
        : undefined;
    const runningTaskIds = Array.isArray(data?.running_tasks)
      ? data.running_tasks.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [];

    const now = new Date();
    const capabilitiesJson = parsedCapabilities
      ? (parsedCapabilities as unknown as Prisma.InputJsonValue)
      : undefined;

    const node = await this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        status: NodeStatus.ONLINE,
        lastSeenAt: now,
        activeJobs,
        maxQueue,
        capacityCpu,
        capacityMemMb,
        version,
        ...(capabilitiesJson !== undefined
          ? { capabilities: capabilitiesJson }
          : {}),
      },
    });

    this.nodeStateCache.set(nodeId, {
      nodeId,
      activeJobs: node.activeJobs,
      runningTaskIds,
      lastSeenAt: node.lastSeenAt ?? now,
      maxQueue: node.maxQueue,
      version: node.version ?? existing?.version ?? null,
      capabilities:
        parsedCapabilities ??
        existing?.capabilities ??
        parseWorkerCapabilities(node.capabilities),
      metrics: resources ?? existing?.metrics ?? null,
    });

    await this.emitWorkersUpdated();
    return node;
  }

  /**
   * Ручное создание записи о воркере
   */
  async create(dto: CreateWorkerDto): Promise<WorkerNode> {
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
   * Возвращает пагинированный список всех узлов с live capabilities и metrics.
   */
  async getAllNodes(
    filters: FiltersDto = {},
  ): Promise<{ nodes: EnrichedWorkerNode[]; total: number }> {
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
    const [rawNodes, total] = await Promise.all([
      this.prisma.workerNode.findMany({
        where,
        skip,
        take: limit,
        orderBy: { registeredAt: 'desc' },
      }),
      this.prisma.workerNode.count({ where }),
    ]);

    const nodes: EnrichedWorkerNode[] = rawNodes.map((node) => {
      const live = this.nodeStateCache.get(node.nodeId);
      const isOnline =
        node.status === NodeStatus.ONLINE &&
        this.onlineNodeIds.has(node.nodeId);
      return {
        ...node,
        capabilities:
          live?.capabilities ?? parseWorkerCapabilities(node.capabilities),
        metrics: isOnline ? (live?.metrics ?? null) : null,
      };
    });

    return { nodes, total };
  }

  /**
   * Находит наиболее подходящий (наименее загруженный) доступный воркер.
   * Исправлен ghost-node баг: при пустом connectedNodeIds всегда возвращается null.
   * Если requiresDiarization === true, выбираются только ноды с capabilities.diarization === true.
   */
  async findAvailableNode(
    connectedNodeIds: string[],
    requiresDiarization = false,
    excludedNodeIds?: ReadonlySet<string>,
  ): Promise<WorkerNode | null> {
    if (!connectedNodeIds || connectedNodeIds.length === 0) {
      return null;
    }

    const candidateIds = excludedNodeIds
      ? connectedNodeIds.filter((id) => !excludedNodeIds.has(id))
      : connectedNodeIds;

    if (candidateIds.length === 0) {
      return null;
    }

    const nodes = await this.prisma.workerNode.findMany({
      where: {
        status: NodeStatus.ONLINE,
        nodeId: { in: candidateIds },
      },
      orderBy: [{ activeJobs: 'asc' }, { lastSeenAt: 'desc' }],
    });

    const available = nodes.find((node) => {
      const live = this.nodeStateCache.get(node.nodeId);
      const activeJobs = live ? live.activeJobs : node.activeJobs;
      const maxQueue = live ? live.maxQueue : node.maxQueue;
      if (activeJobs >= maxQueue) {
        return false;
      }
      if (requiresDiarization) {
        const caps =
          live?.capabilities ?? parseWorkerCapabilities(node.capabilities);
        return caps?.diarization === true;
      }
      return true;
    });

    return available ?? null;
  }

  /**
   * Агрегированные возможности кластера для GET /api/v1/workers/capabilities и diarization guard.
   */
  async getClusterCapabilities(
    connectedNodeIds?: string[],
  ): Promise<ClusterCapabilitiesDto> {
    const diarizationFeatureEnabled = this.isDiarizationFeatureEnabled();
    const activeIds =
      connectedNodeIds !== undefined
        ? connectedNodeIds
        : Array.from(this.onlineNodeIds);

    if (activeIds.length === 0) {
      const diarizationReason: ClusterDiarizationReason =
        diarizationFeatureEnabled
          ? 'no_online_workers'
          : 'disabled_by_feature_flag';

      return {
        onlineWorkers: 0,
        totalSlots: 0,
        availableSlots: 0,
        diarizationAvailable: false,
        diarizationFeatureEnabled,
        diarizationReason,
        models: [DEFAULT_ASR_MODEL],
        defaultModel: DEFAULT_ASR_MODEL,
      };
    }

    const dbNodes = await this.prisma.workerNode.findMany({
      where: {
        status: NodeStatus.ONLINE,
        nodeId: { in: activeIds },
      },
    });

    const onlineWorkers = dbNodes.length;
    let totalSlots = 0;
    let availableSlots = 0;
    let hasCapableDiarizationWorker = false;
    const modelSet = new Set<string>();
    let defaultModel: string | null = null;

    for (const node of dbNodes) {
      const live = this.nodeStateCache.get(node.nodeId);
      const maxQueue = Math.max(1, live?.maxQueue ?? node.maxQueue);
      const activeJobs = Math.max(0, live?.activeJobs ?? node.activeJobs);
      totalSlots += maxQueue;
      availableSlots += Math.max(0, maxQueue - activeJobs);

      const caps =
        live?.capabilities ?? parseWorkerCapabilities(node.capabilities);
      if (caps) {
        if (caps.diarization) {
          hasCapableDiarizationWorker = true;
        }
        for (const model of caps.models) {
          modelSet.add(model);
        }
        if (!defaultModel && caps.default_model) {
          defaultModel = caps.default_model;
        }
      }
    }

    if (modelSet.size === 0) {
      modelSet.add(DEFAULT_ASR_MODEL);
    }

    let diarizationAvailable = false;
    let diarizationReason: ClusterDiarizationReason | null;

    if (!diarizationFeatureEnabled) {
      diarizationReason = 'disabled_by_feature_flag';
    } else if (onlineWorkers === 0) {
      diarizationReason = 'no_online_workers';
    } else if (!hasCapableDiarizationWorker) {
      diarizationReason = 'no_capable_worker';
    } else {
      diarizationAvailable = true;
      diarizationReason = null;
    }

    return {
      onlineWorkers,
      totalSlots,
      availableSlots,
      diarizationAvailable,
      diarizationFeatureEnabled,
      diarizationReason,
      models: Array.from(modelSet),
      defaultModel: defaultModel ?? DEFAULT_ASR_MODEL,
    };
  }

  /**
   * Публикует SSE-событие workers.updated.
   */
  async emitWorkersUpdated(): Promise<void> {
    try {
      const caps = await this.getClusterCapabilities();
      const payload: SseWorkersUpdatedData = {
        onlineWorkers: caps.onlineWorkers,
        totalSlots: caps.totalSlots,
        availableSlots: caps.availableSlots,
        diarizationAvailable: caps.diarizationAvailable,
        diarizationFeatureEnabled: caps.diarizationFeatureEnabled,
      };
      this.eventEmitter.emit(SSE_WORKERS_UPDATED, payload);
    } catch (error: unknown) {
      this.logger.debug(
        `Не удалось отправить workers.updated: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Увеличивает счетчик активных задач на узле
   */
  async incrementActiveJobs(nodeId: string): Promise<WorkerNode> {
    const node = await this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        activeJobs: {
          increment: 1,
        },
      },
    });
    const live = this.nodeStateCache.get(nodeId);
    if (live) {
      live.activeJobs = node.activeJobs;
    }
    return node;
  }

  /**
   * Уменьшает счетчик активных задач на узле
   */
  async decrementActiveJobs(nodeId: string): Promise<WorkerNode | undefined> {
    const node = await this.prisma.workerNode.findUnique({
      where: { nodeId },
    });

    if (!node || node.activeJobs <= 0) {
      return undefined;
    }

    const updated = await this.prisma.workerNode.update({
      where: { nodeId },
      data: {
        activeJobs: {
          decrement: 1,
        },
      },
    });
    const live = this.nodeStateCache.get(nodeId);
    if (live) {
      live.activeJobs = updated.activeJobs;
    }
    return updated;
  }

  /**
   * Возвращает список всех онлайн воркеров
   */
  async getOnlineNodes(): Promise<Array<{ nodeId: string }>> {
    const activeIds = Array.from(this.onlineNodeIds);
    if (activeIds.length === 0) {
      return [];
    }
    return this.prisma.workerNode.findMany({
      where: { status: NodeStatus.ONLINE, nodeId: { in: activeIds } },
      select: { nodeId: true },
    });
  }

  /**
   * Состояние очереди воркеров из последних register/heartbeat (для мониторинга).
   */
  getNodeStatesForMonitoring(): NodeStateSnapshot[] {
    return Array.from(this.nodeStateCache.values());
  }
}
