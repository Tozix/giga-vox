import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NodeStatus } from '@prisma/client';
import { IsEnum, IsString } from 'class-validator';

/**
 * Базовый DTO для воркера
 */
export class WorkerBaseDto {
  @ApiProperty({ description: 'Уникальный ID ноды', example: 'worker-1' })
  @IsString({ message: 'ID ноды должен быть строкой' })
  nodeId: string;

  @ApiProperty({
    description: 'Текущий статус',
    enum: NodeStatus,
    example: NodeStatus.ONLINE,
  })
  @IsEnum(NodeStatus, { message: 'Некорректный статус' })
  status: NodeStatus;

  @ApiPropertyOptional({ description: 'Версия ПО воркера', example: '1.0.0' })
  @IsString({ message: 'Версия должна быть строкой' })
  version?: string;
}
