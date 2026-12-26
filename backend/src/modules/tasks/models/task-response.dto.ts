import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { TaskEventType, TaskStatus } from '@prisma/client';
import { TaskBaseDto } from './task-base.dto';

export class TaskEventResponseDto {
  @ApiProperty({ description: 'ID события' })
  id: string;

  @ApiProperty({ description: 'ID задачи' })
  taskId: string;

  @ApiProperty({ description: 'Тип события', enum: TaskEventType })
  eventType: TaskEventType;

  @ApiPropertyOptional({ description: 'Нода-источник', nullable: true })
  fromNode?: string | null;

  @ApiPropertyOptional({ description: 'Целевая нода', nullable: true })
  toNode?: string | null;

  @ApiPropertyOptional({ description: 'Причина / детали', nullable: true })
  reason?: string | null;

  @ApiProperty({ description: 'Время события' })
  createdAt: Date;
}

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
    nullable: true,
  })
  transcriptText?: string | null;

  @ApiProperty({
    description: 'Дата создания',
    example: '2026-12-26T12:00:00Z',
  })
  createdAt: Date;

  @ApiPropertyOptional({
    description: 'Дата завершения выполнения',
    nullable: true,
  })
  completedAt?: Date | null;

  @ApiPropertyOptional({
    description: 'Дата начала обработки',
    nullable: true,
  })
  startedAt?: Date | null;

  @ApiPropertyOptional({
    description: 'ID воркера, выполняющего задачу',
    nullable: true,
  })
  assignedNodeId?: string | null;

  @ApiPropertyOptional({
    description: 'Прогресс выполнения (%)',
    minimum: 0,
    maximum: 100,
    nullable: true,
  })
  progressPct?: number | null;

  @ApiPropertyOptional({
    description:
      'Текущий этап обработки: downloading, converting, vad, diarization, transcribing, saving_result',
    example: 'transcribing',
    nullable: true,
  })
  lastStage?: string | null;

  @ApiPropertyOptional({
    description: 'Сообщение об ошибке, если статус FAILED',
    nullable: true,
  })
  errorMessage?: string | null;

  @ApiPropertyOptional({
    description: 'Время обработки аудио в секундах',
    example: 12.5,
    nullable: true,
  })
  processingTime?: number | null;

  @ApiPropertyOptional({
    description: 'Длительность исходного аудио в секундах',
    example: 600.0,
    nullable: true,
  })
  durationSeconds?: number | null;

  @ApiPropertyOptional({
    description: 'Длина расшифрованного текста (количество символов)',
    example: 45,
    nullable: true,
  })
  textLength?: number | null;

  @ApiPropertyOptional({
    description: 'Имя API-токена (в административном списке)',
    nullable: true,
  })
  tokenName?: string | null;

  @ApiPropertyOptional({
    description: 'История событий жизненного цикла задачи',
    type: [TaskEventResponseDto],
  })
  events?: TaskEventResponseDto[];

  @ApiPropertyOptional({
    description: 'Расширенный результат (сегменты, диаризация и метаданные)',
    nullable: true,
    example: {
      speaker_text:
        'Спикер 1: Всем привет, это пример\nСпикер 2: Да, пример текста',
      speaker_text_with_timestamps:
        '[0:00 - 0:02] Спикер 1: Всем привет, это пример\n[0:02 - 0:04] Спикер 2: Да, пример текста',
      segments: [
        {
          start: 0,
          end: 2,
          speaker: 'Спикер 1',
          text: 'Всем привет, это пример',
        },
        { start: 2, end: 4, speaker: 'Спикер 2', text: 'Да, пример текста' },
      ],
      diarization: {
        enabled: false,
        mode: 'fixed_2',
        assigned_segments_count: 0,
      },
    },
  })
  extendedResult?: Record<string, unknown> | null;
}
