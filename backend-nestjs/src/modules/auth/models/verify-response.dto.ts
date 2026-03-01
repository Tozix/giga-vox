import { ApiProperty } from '@nestjs/swagger';

export class VerifyResponseDto {
  @ApiProperty({ description: 'Валиден ли токен' })
  valid: boolean;

  @ApiProperty({ description: 'Имя пользователя', required: false })
  username?: string;
}
