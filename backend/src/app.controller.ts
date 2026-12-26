import { Controller, Get, HttpStatus, Logger, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AppService } from './app.service';
import { HealthResponseDto } from './core/models/health-response.dto';
import { PrismaService } from './core/prisma/prisma.service';
import { WorkersService } from './modules/workers/services/workers.service';

@ApiTags('Система')
@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    private readonly appService: AppService,
    private readonly workersService: WorkersService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('api/health')
  @ApiOperation({
    summary: 'Проверка здоровья API',
    description:
      'Проверяет подключение к PostgreSQL (SELECT 1), состояние планировщика, ' +
      'онлайн-воркеров и доступность диаризации. Возвращает 503 при недоступности БД.',
  })
  @ApiResponse({
    status: 200,
    description: 'Статус системных компонентов (БД доступна)',
    type: HealthResponseDto,
  })
  @ApiResponse({
    status: 503,
    description: 'БД недоступна (db: down)',
    type: HealthResponseDto,
  })
  async getHealth(
    @Res({ passthrough: true }) res?: Response,
  ): Promise<HealthResponseDto> {
    const diarizationFeatureEnabled =
      this.workersService.isDiarizationFeatureEnabled();

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (error: unknown) {
      this.logger.error(
        `Health check DB ping failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      res?.status(HttpStatus.SERVICE_UNAVAILABLE);
      return {
        status: 'degraded',
        scheduler_running: true,
        online_slaves: 0,
        slave_ids: [],
        db: 'down',
        onlineWorkers: 0,
        diarizationAvailable: false,
        diarizationFeatureEnabled,
      };
    }

    const [nodes, capabilities] = await Promise.all([
      this.workersService.getOnlineNodes(),
      this.workersService.getClusterCapabilities(),
    ]);

    const slaveIds = nodes.map((node) => node.nodeId);

    return {
      status: 'healthy',
      scheduler_running: true,
      online_slaves: capabilities.onlineWorkers,
      slave_ids: slaveIds,
      db: 'up',
      onlineWorkers: capabilities.onlineWorkers,
      diarizationAvailable: capabilities.diarizationAvailable,
      diarizationFeatureEnabled: capabilities.diarizationFeatureEnabled,
    };
  }

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
