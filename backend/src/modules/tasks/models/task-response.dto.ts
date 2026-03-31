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

  @ApiPropertyOptional({ description: 'Дата начала обработки' })
  startedAt?: Date;

  @ApiPropertyOptional({ description: 'ID воркера, выполняющего задачу' })
  assignedNodeId?: string;

  @ApiPropertyOptional({
    description: 'Прогресс выполнения (%)',
    minimum: 0,
    maximum: 100,
  })
  progressPct?: number;

  @ApiPropertyOptional({
    description:
      'Текущий этап обработки: loading_audio, diarization, transcribing, saving_result',
    example: 'transcribing',
  })
  lastStage?: string;

  @ApiPropertyOptional({
    description: 'Сообщение об ошибке, если статус FAILED',
  })
  errorMessage?: string;

  @ApiPropertyOptional({
    description: 'Время обработки аудио в секундах',
    example: 12.5,
  })
  processingTime?: number;

  @ApiPropertyOptional({
    description: 'Длительность исходного аудио в секундах',
    example: 600.0,
  })
  durationSeconds?: number;

  @ApiPropertyOptional({
    description: 'Длина расшифрованного текста (количество символов)',
    example: 45,
  })
  textLength?: number;

  @ApiPropertyOptional({
    description: 'Расширенный результат (сегменты диаризации и т.д.)',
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
        enabled: true,
        mode: 'fixed_2',
        assigned_segments_count: 2,
      },
    },
  })
  extendedResult?: any;
}
