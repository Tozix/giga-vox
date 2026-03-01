import { ApiProperty } from '@nestjs/swagger';

/**
 * DTO данных профиля пользователя
 */
export class ProfileResponseDto {
  @ApiProperty({ description: 'Уникальное имя пользователя' })
  username: string;

  @ApiProperty({
    description: 'Роль или тип пользователя в системе',
    example: 'admin',
  })
  type: string;

  @ApiProperty({ description: 'ID токена (для истории задач)' })
  tokenId: number;
}
