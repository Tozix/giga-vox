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

  @ApiProperty({
    description: 'ID привязанного токена (null для входа администратора)',
    example: 'cl...',
    nullable: true,
  })
  tokenId: string | null;
}
