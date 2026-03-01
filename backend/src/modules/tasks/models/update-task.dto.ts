import { PartialType } from '@nestjs/swagger';
import { CreateTaskDto } from './create-task.dto';

/**
 * DTO для обновления параметров задачи
 */
export class UpdateTaskDto extends PartialType(CreateTaskDto) {}
