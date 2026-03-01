import { ApiProperty } from '@nestjs/swagger';

/**
 * DTO ответа при успешном входе (JWT)
 */
export class LoginResponseDto {
  @ApiProperty({ description: 'JWT токен доступа для авторизации запросов' })
  access_token: string;
}
