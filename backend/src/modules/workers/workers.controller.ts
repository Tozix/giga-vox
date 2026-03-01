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
import { CreateWorkerDto } from './models/create-worker.dto';
import { WorkerQueueStateDto } from './models/worker-queue-state.dto';
import { WorkerResponseDto } from './models/worker-response.dto';
import { WorkersPaginateDto } from './models/workers-paginate.dto';
import { WorkersService } from './services/workers.service';

/**
 * Контроллер для управления вычислительными узлами (воркерами)
 */
@ApiTags('Воркеры')
@ApiBearerAuth()
@Controller('api/v1/workers')
@UseGuards(AuthGuard('jwt'))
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
      'Возвращает пагинированный список вычислительных узлов. ' +
      'Этот метод позволяет узнать текущую загрузку и статус каждого воркера, ' +
      'сколько активных задач (activeJobs) они выполняют в данным момент. ' +
      'Параметры пагинации не обязательны.',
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
   * Состояние очереди воркеров (из последних heartbeat): активные задачи, список taskId в работе.
   */
  @Get('queue-state')
  @ApiOperation({
    summary: 'Состояние очереди воркеров',
    description:
      'Возвращает по каждому подключённому воркеру: activeJobs, runningTaskIds, lastSeenAt, maxQueue. ' +
      'Данные обновляются из heartbeat.',
  })
  @ApiResponse({
    status: 200,
    description: 'Состояние очередей по нодам',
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
      })),
    };
  }

  /**
   * Ручное создание нового воркера
   */
  @Post()
  @Roles(GlobalRole.ADMIN)
  @ApiOperation({
    summary: 'Создать новый воркер',
    description:
      'Ручное создание сущности воркера(вычислительного узла) администратором базы. ' +
      'Обычно воркеры регистрируются автоматически по веб-сокетам, ' +
      'но этот эндпоинт позволяет добавить запись при необходимости. Требует права администратора. ' +
      'Поле nodeId обязательно.',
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
