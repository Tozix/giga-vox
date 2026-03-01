import { ApiProperty } from '@nestjs/swagger';

/**
 * DTO для ответа с данными токена
 */
export class TokenResponseDto {
  @ApiProperty({ description: 'ID токена', example: 'cl...' })
  id: string;

  @ApiProperty({ description: 'Значение токена', example: 'eyJhb...' })
  token: string;

  @ApiProperty({
    description: 'Название токена',
    required: false,
    example: 'Default Token',
  })
  name?: string;

  @ApiProperty({ description: 'Статус активности', example: true })
  isActive: boolean;

  @ApiProperty({
    description: 'Дата создания',
    example: '2024-03-01T12:00:00Z',
  })
  createdAt: Date;

  @ApiProperty({
    description: 'Дата последнего обновления',
    example: '2024-03-01T15:30:00Z',
  })
  updatedAt: Date;
}
