import { ApiProperty } from '@nestjs/swagger';

/**
 * DTO ответа со статистикой задач
 */
export class TaskStatsResponseDto {
  @ApiProperty({ description: 'Всего задач', example: 100 })
  total: number;

  @ApiProperty({ description: 'Завершено успешно', example: 85 })
  completed: number;

  @ApiProperty({ description: 'Ошибка выполнения', example: 5 })
  failed: number;

  @ApiProperty({ description: 'В очереди', example: 8 })
  pending: number;

  @ApiProperty({ description: 'В обработке', example: 2 })
  processing: number;
}
