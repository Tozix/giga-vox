import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import { TasksService } from './services/tasks.service';

/**
 * Внутренний контроллер для служебных эндпоинтов, не требующих JWT авторизации
 */
@ApiTags('Внутренние')
@Controller('api/internal')
export class InternalController {
  constructor(
    private readonly tasksService: TasksService,
    private readonly configService: ConfigService,
  ) {}

  @Get('files/:taskId')
  @ApiOperation({
    summary: 'Скачать аудиофайл задачи',
    description:
      '**Флоу работы**: Этот эндпоинт вызывается воркером ПОСЛЕ получения события о новой задаче. ' +
      'Воркер с помощью переданного секретного токена скачивает бинарный файл себе на физический диск, ' +
      'а затем уже начинает прогон ML-модели для расшифровки. ' +
      'Необходимо обязательно передавать NODE_TOKEN в виде query-параметра token.',
  })
  @ApiQuery({
    name: 'token',
    description: 'Секретный токен',
    required: true,
    example: 'secret_node_token',
  })
  @ApiResponse({
    status: 200,
    description: 'Аудиофайл в формате octet-stream',
  })
  @ApiResponse({
    status: 403,
    description: 'Недопустимый токен (invalid token)',
    content: {
      'application/json': {
        example: {
          statusCode: 403,
          message: 'invalid token',
        },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Файл не найден',
    content: {
      'application/json': {
        example: {
          statusCode: 404,
          message: 'file not found',
        },
      },
    },
  })
  async downloadFile(
    @Param('taskId') taskId: string,
    @Query('token') token: string,
    @Res() res: Response,
  ) {
    if (token !== this.configService.get('NODE_TOKEN')) {
      throw new HttpException('invalid token', HttpStatus.FORBIDDEN);
    }

    const task = await this.tasksService.findByTaskId(taskId);
    if (!task) {
      throw new HttpException('task not found', HttpStatus.NOT_FOUND);
    }
    if (!task.filePath) {
      throw new HttpException(
        'file not found (no file path)',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!existsSync(task.filePath)) {
      throw new HttpException('file missing on disk', HttpStatus.NOT_FOUND);
    }

    res.set({
      'Content-Type': 'application/octet-stream',
    });

    const fileStream = createReadStream(task.filePath);
    fileStream.pipe(res);
  }
}
