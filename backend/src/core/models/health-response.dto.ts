import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  @ApiProperty({
    description: 'Текущий статус API (healthy | degraded)',
    example: 'healthy',
  })
  status: 'healthy' | 'degraded';

  @ApiProperty({
    description: 'Статус планировщика задач (всегда true для NestJS)',
    example: true,
  })
  scheduler_running: boolean;

  @ApiProperty({
    description: 'Количество онлайн воркеров (обратная совместимость)',
    example: 1,
  })
  online_slaves: number;

  @ApiProperty({
    description: 'Список ID подключенных воркеров (обратная совместимость)',
    type: [String],
    example: ['worker-1'],
  })
  slave_ids: string[];

  @ApiProperty({
    description: 'Статус подключения к базе данных PostgreSQL',
    example: 'up',
  })
  db: 'up' | 'down';

  @ApiProperty({
    description: 'Количество подключенных онлайн воркеров',
    example: 1,
  })
  onlineWorkers: number;

  @ApiProperty({
    description: 'Доступна ли диаризация в кластере прямо сейчас',
    example: false,
  })
  diarizationAvailable: boolean;

  @ApiProperty({
    description: 'Включён ли глобальный feature-flag диаризации',
    example: false,
  })
  diarizationFeatureEnabled: boolean;
}
