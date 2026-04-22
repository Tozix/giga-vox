import { ApiProperty } from '@nestjs/swagger';
import { TaskStatus } from '@prisma/client';

class ActiveTaskItemDto {
  @ApiProperty({ description: 'ID задачи' })
  taskId: string;

  @ApiProperty({ description: 'Статус', enum: TaskStatus })
  status: TaskStatus;

  @ApiProperty({ description: 'Дата создания' })
  createdAt: Date;

  @ApiProperty({ description: 'Дата начала обработки', required: false })
  startedAt?: Date;

  @ApiProperty({ description: 'ID назначенного воркера', required: false })
  assignedNodeId?: string;

  @ApiProperty({ description: 'Прогресс (%)', required: false })
  progressPct?: number;

  @ApiProperty({ description: 'Текущий этап', required: false })
  lastStage?: string;

  @ApiProperty({ description: 'URL аудио', required: false })
  audioUrl?: string;

  @ApiProperty({ description: 'Путь к файлу', required: false })
  filePath?: string;

  @ApiProperty({ description: 'Размер файла', required: false })
  fileSize?: number;

  @ApiProperty({ description: 'Длительность (сек)', required: false })
  durationSeconds?: number;

  @ApiProperty({ description: 'Сообщение об ошибке', required: false })
  errorMessage?: string;

  @ApiProperty({ description: 'Имя токена', required: false })
  tokenName?: string;
}

class MonitoringStatsDto {
  @ApiProperty({ description: 'Всего задач' })
  total: number;

  @ApiProperty({ description: 'В очереди' })
  pending: number;

  @ApiProperty({ description: 'В обработке' })
  processing: number;

  @ApiProperty({ description: 'Завершено' })
  completed: number;

  @ApiProperty({ description: 'Ошибки' })
  failed: number;
}

export class MonitoringSummaryDto {
  @ApiProperty({
    type: [ActiveTaskItemDto],
    description: 'Активные задачи (PENDING + PROCESSING)',
  })
  activeTasks: ActiveTaskItemDto[];

  @ApiProperty({
    type: MonitoringStatsDto,
    description: 'Статистика по статусам',
  })
  stats: MonitoringStatsDto;
}
