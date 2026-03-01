import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

/**
 * DTO для обновления существующего токена
 */
export class UpdateTokenDto {
  @ApiPropertyOptional({
    description: 'Новое название токена',
    example: 'Веб-дашборд',
  })
  @IsString({ message: 'Название должно быть строкой' })
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({
    description: 'Статус активности токена',
    example: true,
  })
  @IsBoolean({ message: 'Статус должен быть булевым значением' })
  @IsOptional()
  isActive?: boolean;
}
