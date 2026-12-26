import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CreateWorkerDto } from './create-worker.dto';
import type {
  WorkerCapabilities,
  WorkerResources,
} from './worker-capabilities.dto';

/**
 * DTO ответа с данными воркера
 */
export class WorkerResponseDto extends CreateWorkerDto {
  @ApiProperty({ description: 'Количество активных задач', example: 0 })
  activeJobs: number;

  @ApiPropertyOptional({
    description: 'Последний раз был в сети',
    example: '2026-12-26T12:00:00Z',
    nullable: true,
  })
  lastSeenAt?: Date | null;

  @ApiProperty({ description: 'Является ли мастером', example: false })
  isMaster: boolean;

  @ApiProperty({
    description: 'Дата регистрации',
    example: '2026-12-26T10:00:00Z',
  })
  registeredAt: Date;

  @ApiPropertyOptional({
    description: 'Заявленные возможности воркера (модели, диаризация, VAD)',
    nullable: true,
  })
  capabilities?: WorkerCapabilities | null;

  @ApiPropertyOptional({
    description: 'Актуальные метрики ресурсов из последнего heartbeat',
    nullable: true,
  })
  metrics?: WorkerResources | null;
}
