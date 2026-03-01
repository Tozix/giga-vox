import { ApiProperty } from '@nestjs/swagger';
import { WorkerResponseDto } from './worker-response.dto';

/**
 * DTO для пагинированного списка воркеров
 */
export class WorkersPaginateDto {
  @ApiProperty({ type: [WorkerResponseDto], description: 'Список воркеров' })
  data: WorkerResponseDto[];

  @ApiProperty({ description: 'Всего элементов' })
  total: number;
}
