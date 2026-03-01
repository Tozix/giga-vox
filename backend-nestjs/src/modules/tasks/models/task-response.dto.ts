import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { TaskStatus } from '@prisma/client';
import { TaskBaseDto } from './task-base.dto';

/**
 * DTO ответа с данными задачи
 */
export class TaskResponseDto extends OmitType(TaskBaseDto, [] as const) {
  @ApiProperty({
    description: 'Уникальный ID задачи',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  taskId: string;

  @ApiProperty({
    description: 'Текущий статус',
    enum: TaskStatus,
    example: TaskStatus.PENDING,
  })
  status: TaskStatus;

  @ApiPropertyOptional({
    description: 'Результат транскрибирования текста',
    example: 'Всем привет, это пример расшифрованного текста.',
  })
  transcriptText?: string;

  @ApiProperty({
    description: 'Дата создания',
    example: '2024-03-01T12:00:00Z',
  })
  createdAt: Date;

  @ApiPropertyOptional({ description: 'Дата завершения выполнения' })
  completedAt?: Date;

  @ApiPropertyOptional({
    description: 'Прогресс выполнения (%)',
    minimum: 0,
    maximum: 100,
  })
  progressPct?: number;

  @ApiPropertyOptional({
    description: 'Сообщение об ошибке, если статус FAILED',
  })
  errorMessage?: string;
}
