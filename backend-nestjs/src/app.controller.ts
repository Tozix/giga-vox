import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';
import { HealthResponseDto } from './core/models/health-response.dto';
import { WorkersService } from './modules/workers/services/workers.service';

@ApiTags('Система')
@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly workersService: WorkersService,
  ) {}

  @Get('api/health')
  @ApiOperation({
    summary: 'Проверка здоровья API',
    description:
      'Этот эндпоинт используется для проверки текущего состояния работы приложения, ' +
      'планировщика задач (cron) и всех доступных вычислительных узлов (воркеров). ' +
      'Он может использоваться внешними системами мониторинга (например, Prometheus/Grafana) ' +
      'для поддержания постоянного соединения (healthcheck).',
  })
  @ApiResponse({
    status: 200,
    description: 'Статус системных компонентов',
    type: HealthResponseDto,
  })
  async getHealth(): Promise<HealthResponseDto> {
    const nodes = await this.workersService.getOnlineNodes();
    return {
      status: 'healthy',
      scheduler_running: true,
      online_slaves: nodes.length,
      slave_ids: nodes.map((node) => node.nodeId),
    };
  }

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
