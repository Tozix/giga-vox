import { ApiProperty } from '@nestjs/swagger';
import { CreateWorkerDto } from './create-worker.dto';

/**
 * DTO ответа с данными воркера
 */
export class WorkerResponseDto extends CreateWorkerDto {
  @ApiProperty({ description: 'Количество активных задач', example: 2 })
  activeJobs: number;

  @ApiProperty({
    description: 'Последний раз был в сети',
    example: '2024-03-01T12:00:00Z',
  })
  lastSeenAt: Date;

  @ApiProperty({ description: 'Является ли мастером', example: false })
  isMaster: boolean;

  @ApiProperty({
    description: 'Дата регистрации',
    example: '2024-03-01T10:00:00Z',
  })
  registeredAt: Date;
}
