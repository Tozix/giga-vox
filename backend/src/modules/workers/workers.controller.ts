import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FiltersDto } from '../../common/models/filters.dto';
import { GlobalRole } from '../../common/models/global-role.enum';
import { Roles } from '../../core/decorators/roles.decorator';
import { RolesGuard } from '../../core/guards/roles.guard';
import { CreateWorkerDto } from './models/create-worker.dto';
import { ClusterCapabilitiesDto } from './models/worker-capabilities.dto';
import {
  WorkerQueueStateDto,
  WorkersQueueStateResponseDto,
} from './models/worker-queue-state.dto';
import { WorkerResponseDto } from './models/worker-response.dto';
import { WorkersPaginateDto } from './models/workers-paginate.dto';
import { WorkersService } from './services/workers.service';

/**
 * Контроллер для управления вычислительными узлами (воркерами)
 */
@ApiTags('Воркеры')
@ApiBearerAuth()
@Controller('api/v1/workers')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@UseInterceptors(ClassSerializerInterceptor)
export class WorkersController {
  constructor(private readonly workersService: WorkersService) {}

  /**
   * Возвращает пагинированный список всех зарегистрированных воркеров
   */
  @Get()
  @ApiOperation({
    summary: 'Получить список воркеров',
    description:
      'Возвращает пагинированный список вычислительных узлов с актуальными capabilities и метриками ресурсов.',
  })
  @ApiResponse({
    status: 200,
    description: 'Пагинированный список воркеров',
    type: WorkersPaginateDto,
  })
  async getAllWorkers(
    @Query() filters: FiltersDto,
  ): Promise<WorkersPaginateDto> {
    const { nodes, total } = await this.workersService.getAllNodes(filters);
    return {
      data: nodes.map((node) => Object.assign(new WorkerResponseDto(), node)),
      total,
    };
  }

  /**
   * Состояние очереди воркеров (из последних heartbeat): активные задачи, ресурсы и capabilities.
   */
  @Get('queue-state')
  @ApiOperation({
    summary: 'Состояние очереди воркеров',
    description:
      'Возвращает по каждому подключённому воркеру: activeJobs, runningTaskIds, lastSeenAt, maxQueue, capabilities и метрики ресурсов.',
  })
  @ApiResponse({
    status: 200,
    description: 'Состояние очередей по нодам',
    type: WorkersQueueStateResponseDto,
  })
  getQueueState(): { nodes: WorkerQueueStateDto[] } {
    const nodes = this.workersService.getNodeStatesForMonitoring();
    return {
      nodes: nodes.map((n) => ({
        nodeId: n.nodeId,
        activeJobs: n.activeJobs,
        runningTaskIds: n.runningTaskIds,
        lastSeenAt: n.lastSeenAt,
        maxQueue: n.maxQueue,
        capabilities: n.capabilities,
        memRssMb: n.metrics?.mem_rss_mb ?? null,
        memPct: n.metrics?.mem_pct ?? null,
        memTotalMb: n.metrics?.mem_total_mb ?? null,
        cpuCores: n.metrics?.cpu_cores ?? null,
        onnxThreads: n.metrics?.onnx_threads ?? null,
        version: n.version,
      })),
    };
  }

  /**
   * Сводные возможности кластера (онлайн-воркеры, слоты, доступность диаризации, модели).
   */
  @Get('capabilities')
  @ApiOperation({
    summary: 'Возможности кластера воркеров',
    description:
      'Возвращает сводку по онлайн-воркерам, слотам обработки, доступности диаризации и поддерживаемым ASR-моделям.',
  })
  @ApiResponse({
    status: 200,
    description: 'Возможности кластера',
    type: ClusterCapabilitiesDto,
  })
  async getCapabilities(): Promise<ClusterCapabilitiesDto> {
    const caps = await this.workersService.getClusterCapabilities();
    return Object.assign(new ClusterCapabilitiesDto(), caps);
  }

  /**
   * Ручное создание нового воркера
   */
  @Post()
  @Roles(GlobalRole.ADMIN)
  @ApiOperation({
    summary: 'Создать новый воркер',
    description:
      'Ручное создание сущности воркера (вычислительного узла) администратором. Требует GlobalRole.ADMIN.',
  })
  @ApiResponse({
    status: 201,
    description: 'Воркер успешно создан',
    type: WorkerResponseDto,
  })
  async create(
    @Body() createWorkerDto: CreateWorkerDto,
  ): Promise<WorkerResponseDto> {
    const worker = await this.workersService.create(createWorkerDto);
    return Object.assign(new WorkerResponseDto(), worker);
  }
}
