import { ApiProperty } from '@nestjs/swagger';
import { TaskBaseDto } from './task-base.dto';

/**
 * DTO для создания задачи
 */
export class CreateTaskDto extends TaskBaseDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Аудиофайл для транскрибации (если нет audioUrl)',
    required: false,
    example: 'my-audio.mp3',
  })
  file?: unknown;
}
