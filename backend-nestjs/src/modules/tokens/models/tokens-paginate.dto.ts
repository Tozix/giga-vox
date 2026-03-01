import { ApiProperty } from '@nestjs/swagger';
import { TokenResponseDto } from './token-response.dto';

/**
 * DTO для пагинированного списка токенов
 */
export class TokensPaginateDto {
  @ApiProperty({ type: [TokenResponseDto], description: 'Список токенов' })
  data: TokenResponseDto[];

  @ApiProperty({ description: 'Общее количество токенов' })
  total: number;
}
