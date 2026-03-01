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
    example: {
      data: [
        {
          id: 1,
          nodeId: 'worker-gpu-001',
          status: 'ONLINE',
          activeJobs: 2,
          maxQueue: 4,
          capacityCpu: 16,
          capacityMemMb: 32768,
          version: '1.0.0',
          lastSeenAt: '2024-01-01T10:00:00Z',
          uptimeSeconds: 3600,
          cpuUsagePercent: 45.2,
          memoryUsagePercent: 67.8,
          tasksCompleted: 150,
          tasksFailed: 2,
          avgProcessingTimeMs: 120000
        },
        {
          id: 2,
          nodeId: 'worker-cpu-002',
          status: 'DRAINING',
          activeJobs: 0,
          maxQueue: 8,
          capacityCpu: 32,
          capacityMemMb: 65536,
          version: '1.0.0',
          lastSeenAt: '2024-01-01T10:00:00Z',
          uptimeSeconds: 7200,
          cpuUsagePercent: 12.5,
          memoryUsagePercent: 23.1,
          tasksCompleted: 200,
          tasksFailed: 1,
          avgProcessingTimeMs: 180000
        }
      ],
      total: 2
    }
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
