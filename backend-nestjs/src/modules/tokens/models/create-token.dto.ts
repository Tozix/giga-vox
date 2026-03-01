import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

/**
 * DTO для создания нового токена
 */
export class CreateTokenDto {
  @ApiProperty({
    description: 'Название токена для идентификации',
    example: 'Мобильное приложение',
    required: false,
  })
  @IsString({ message: 'Название должно быть строкой' })
  @IsOptional()
  name?: string;
}
