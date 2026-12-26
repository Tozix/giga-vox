import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { WorkerCapabilities } from './worker-capabilities.dto';

/**
 * DTO состояния очереди одного воркера (из последнего heartbeat).
 */
export class WorkerQueueStateDto {
  @ApiProperty({ description: 'Идентификатор ноды' })
  nodeId: string;

  @ApiProperty({ description: 'Число задач в обработке' })
  activeJobs: number;

  @ApiProperty({
    description: 'Список taskId задач, выполняемых на ноде',
    type: [String],
  })
  runningTaskIds: string[];

  @ApiProperty({ description: 'Время последнего heartbeat' })
  lastSeenAt: Date;

  @ApiProperty({ description: 'Максимальный размер очереди ноды' })
  maxQueue: number;

  @ApiPropertyOptional({
    description: 'Возможности воркера',
    nullable: true,
  })
  capabilities?: WorkerCapabilities | null;

  @ApiPropertyOptional({ description: 'Потребление памяти RSS (MB)' })
  memRssMb?: number | null;

  @ApiPropertyOptional({ description: 'Процент использования памяти' })
  memPct?: number | null;

  @ApiPropertyOptional({ description: 'Лимит памяти воркера (MB)' })
  memTotalMb?: number | null;

  @ApiPropertyOptional({ description: 'Выделенные CPU-ядра' })
  cpuCores?: number | null;

  @ApiPropertyOptional({ description: 'Потоки ONNX Runtime' })
  onnxThreads?: number | null;

  @ApiPropertyOptional({ description: 'Версия воркера', nullable: true })
  version?: string | null;
}

export class WorkersQueueStateResponseDto {
  @ApiProperty({
    description: 'Состояние очереди по подключённым воркерам (из heartbeat)',
    type: [WorkerQueueStateDto],
  })
  nodes: WorkerQueueStateDto[];
}
