import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Logger,
  NotFoundException,
  Param,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import * as path from 'path';
import {
  extractBearerToken,
  isPathInsideDir,
  timingSafeCompare,
} from '../../core/utils/crypto.util';
import { TasksService } from './services/tasks.service';

/**
 * Внутренний контроллер для скачивания локальных аудиофайлов воркерами.
 * Авторизация строго через заголовок Authorization: Bearer <NODE_TOKEN> (без ?token=).
 */
@ApiTags('Внутренние')
@ApiBearerAuth()
@Controller('api/internal')
export class InternalController {
  private readonly logger = new Logger(InternalController.name);

  constructor(
    private readonly tasksService: TasksService,
    private readonly configService: ConfigService,
  ) {}

  @Get('files/:taskId')
  @ApiOperation({
    summary: 'Скачать аудиофайл задачи (для воркера)',
    description:
      'Вызывается воркером после получения task_offer с auth_required=true. ' +
      'Требуется заголовок Authorization: Bearer <NODE_TOKEN>. Передача токена в query-параметрах запрещена.',
  })
  @ApiResponse({
    status: 200,
    description: 'Аудиофайл в формате application/octet-stream',
  })
  @ApiResponse({
    status: 401,
    description: 'Отсутствует заголовок Authorization: Bearer <NODE_TOKEN>',
  })
  @ApiResponse({
    status: 403,
    description: 'Недействительный NODE_TOKEN или запрещённый путь к файлу',
  })
  @ApiResponse({
    status: 404,
    description: 'Задача или файл не найдены',
  })
  async downloadFile(
    @Param('taskId') taskId: string,
    @Headers('authorization') authHeader: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const providedToken = extractBearerToken(authHeader);
    if (!providedToken) {
      throw new UnauthorizedException(
        'Missing Authorization: Bearer <NODE_TOKEN> header',
      );
    }

    const expectedToken = this.configService.get<string>('NODE_TOKEN');
    if (!timingSafeCompare(providedToken, expectedToken)) {
      throw new ForbiddenException('Invalid node token');
    }

    const task = await this.tasksService.findByTaskId(taskId);
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    if (!task.filePath) {
      throw new NotFoundException('File not found (no file path)');
    }

    const uploadDir =
      this.configService.get<string>('UPLOAD_DIR') || './uploads';
    if (!isPathInsideDir(task.filePath, uploadDir)) {
      throw new ForbiddenException('Invalid file path');
    }

    const resolvedPath = path.resolve(task.filePath);
    if (!existsSync(resolvedPath)) {
      throw new NotFoundException('File missing on disk');
    }

    res.set({
      'Content-Type': 'application/octet-stream',
    });

    const fileStream = createReadStream(resolvedPath);
    fileStream.on('error', (err: NodeJS.ErrnoException) => {
      this.logger.warn(
        `Ошибка чтения файла задачи ${taskId} (${resolvedPath}): ${err.message}`,
      );
      if (!res.headersSent) {
        const status = err.code === 'ENOENT' ? 404 : 500;
        res.status(status).json({
          statusCode: status,
          message:
            err.code === 'ENOENT'
              ? 'File missing on disk'
              : 'File stream error',
        });
      } else {
        res.destroy();
      }
    });
    res.on('close', () => {
      if (!fileStream.destroyed) {
        fileStream.destroy();
      }
    });
    fileStream.pipe(res);
  }
}
