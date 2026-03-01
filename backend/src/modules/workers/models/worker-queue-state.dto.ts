import { ApiProperty } from '@nestjs/swagger';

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
}

export class WorkersQueueStateResponseDto {
  @ApiProperty({
    description: 'Состояние очереди по подключённым воркерам (из heartbeat)',
    type: [WorkerQueueStateDto],
  })
  nodes: WorkerQueueStateDto[];
}
