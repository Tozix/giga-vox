import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  @ApiProperty({
    description: 'Текущий статус API',
    example: 'healthy',
  })
  status: string;

  @ApiProperty({
    description: 'Статус планировщика задач (всегда true для NestJS)',
    example: true,
  })
  scheduler_running: boolean;

  @ApiProperty({
    description: 'Количество онлайн воркеров',
    example: 2,
  })
  online_slaves: number;

  @ApiProperty({
    description: 'Список ID подключенных воркеров',
    type: [String],
    example: ['worker-1', 'worker-2'],
  })
  slave_ids: string[];
}
