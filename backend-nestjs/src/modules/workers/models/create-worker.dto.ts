import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional } from 'class-validator';
import { WorkerBaseDto } from './worker-base.dto';

/**
 * DTO для создания воркера
 */
export class CreateWorkerDto extends WorkerBaseDto {
  @ApiPropertyOptional({ description: 'Количество ядер CPU', example: 8 })
  @IsInt({ message: 'CPU должен быть целым числом' })
  @IsOptional()
  capacityCpu?: number;

  @ApiPropertyOptional({ description: 'Объем RAM (MB)', example: 16384 })
  @IsInt({ message: 'RAM должен быть целым числом' })
  @IsOptional()
  capacityMemMb?: number;

  @ApiPropertyOptional({
    description: 'Максимальный размер очереди',
    default: 4,
    example: 4,
  })
  @IsInt({ message: 'Очередь должна быть целым числом' })
  @IsOptional()
  maxQueue?: number = 4;
}
