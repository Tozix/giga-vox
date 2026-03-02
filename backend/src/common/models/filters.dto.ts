import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';

/**
 * Базовый DTO для фильтрации и пагинации
 */
export class FiltersDto {
  @ApiPropertyOptional({
    description: 'Номер страницы (с 1)',
    default: 1,
    example: 1,
  })
  @IsInt({ message: 'Номер страницы должен быть целым числом' })
  @Min(1, { message: 'Минимальный номер страницы — 1' })
  @Type(() => Number)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Количество элементов на странице',
    default: 10,
    example: 10,
  })
  @IsInt({ message: 'Количество на странице должно быть целым числом' })
  @Min(1, { message: 'Минимальное количество — 1' })
  @Type(() => Number)
  @IsOptional()
  limit?: number = 10;

  @ApiPropertyOptional({
    description: 'Поисковый запрос (нечувствителен к регистру)',
    example: 'search phrase',
  })
  @IsString({ message: 'Поисковый запрос должен быть строкой' })
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Фильтр по статусу задачи. Несколько значений через запятую: PENDING, PROCESSING, COMPLETED, FAILED',
    example: 'PENDING,PROCESSING',
  })
  @IsString()
  @IsOptional()
  status?: string;
}
