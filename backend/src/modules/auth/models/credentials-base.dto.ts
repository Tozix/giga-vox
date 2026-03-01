import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

/**
 * Базовый DTO для учетных данных
 */
export class CredentialsBaseDto {
  @ApiProperty({ description: 'Имя пользователя (логин)', example: 'admin' })
  @IsString({ message: 'Имя пользователя должно быть строкой' })
  username: string;

  @ApiProperty({ description: 'Пароль учётной записи', example: 'password123' })
  @IsString({ message: 'Пароль должен быть строкой' })
  @MinLength(4, { message: 'Пароль слишком короткий (минимум 4 символа)' })
  password: string;
}
