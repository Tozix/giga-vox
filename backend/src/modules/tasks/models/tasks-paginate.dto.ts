import { ApiProperty } from '@nestjs/swagger';
import { TaskResponseDto } from './task-response.dto';

/**
 * DTO для пагинированного списка задач
 */
export class TasksPaginateDto {
  @ApiProperty({ type: [TaskResponseDto], description: 'Список задач' })
  data: TaskResponseDto[];

  @ApiProperty({ description: 'Всего элементов' })
  total: number;
}
