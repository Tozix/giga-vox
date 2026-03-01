import { ApiProperty } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { TaskBaseDto } from './task-base.dto';

/**
 * DTO для создания задачи (multipart/form-data).
 * Поле file извлекается multer и в body может не попадать — разрешаем его в whitelist.
 */
export class CreateTaskDto extends TaskBaseDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Аудиофайл для транскрибации (если нет audioUrl)',
    required: false,
    example: 'my-audio.mp3',
  })
  @IsOptional()
  file?: unknown;
}
