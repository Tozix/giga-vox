import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  Query,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { FiltersDto } from '../../common/models/filters.dto';
import type { AuthenticatedRequest } from '../auth/models/authenticated-request.interface';
import { CreateTaskDto } from './models/create-task.dto';
import { TaskResponseDto } from './models/task-response.dto';
import { TaskStatsResponseDto } from './models/task-stats-response.dto';
import { TasksPaginateDto } from './models/tasks-paginate.dto';
import { MonitoringSummaryDto } from './models/monitoring-summary.dto';
import { TasksService } from './services/tasks.service';

/**
 * Контроллер для управления задачами транскрибации
 */
@ApiTags('Задачи транскрибации')
@ApiBearerAuth()
@Controller('api/v1/transcription')
@UseGuards(AuthGuard('jwt'))
@UseInterceptors(ClassSerializerInterceptor)
export class TasksController {
  private readonly logger = new Logger(TasksController.name);

  constructor(private readonly tasksService: TasksService) {}

  /**
   * Создает новую задачу на транскрибацию аудиофайла или по ссылке.
   *
   * @example
   * POST /api/v1/transcription/submit
   * {
   *   "audioUrl": "https://example.com/audio.mp3",
   *   "model": "v2_rnnt"
   * }
   */
  @Post('submit')
  @ApiOperation({
    summary: 'Создать задачу на транскрибацию',
    description:
      'Основной эндпоинт для запуска процесса распознавания речи по новому стандарту API. ' +
      'Пользователь передает аудио (либо загружая файл, либо передав ссылку audioUrl). ' +
      'Задача ставится в очередь (статус PENDING) со всеми настройками (пунктуация, диаризация спикеров и т.д). ' +
      'Далее свободный воркер подхватывает задачу и возвращает результаты. Требуется JWT авторизация.\n\n' +
      '**Параметры (в формате camelCase):**\n' +
      '- `file` (binary, опционально, если задан audioUrl): Локальный файл для загрузки.\n' +
      '- `audioUrl` (string, опционально, если передан file): Прямая HTTP(S) ссылка на файл.\n' +
      '- `model` (string, необязательно): Модель GigaAM (`v2_ctc`, `v2_rnnt`, `v3_ctc`, `v3_rnnt`, `v3_e2e_ctc`, `v3_e2e_rnnt`).\n' +
      '- `punctuationMode` (string, необязательно): Режим пунктуации (`basic`, `pro`).\n' +
      '- `diarizationEnabled` (boolean, необязательно): Определять ли спикеров (`true`, `false`).\n' +
      '- `speakerMode` (string, необязательно): Настройка алгоритма спикеров (`fixed_2` или `auto`).\n' +
      '- `numSpeakers` (number, необязательно), `maxSpeakers` (number, необязательно).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'Параметры транскрибации и аудиофайл',
    type: CreateTaskDto,
    examples: {
      url_example: {
        summary: 'Пример расшифровки по ссылке (URL)',
        value: {
          audioUrl: 'https://example.com/audio.mp3',
          model: 'v3_rnnt',
          punctuationMode: 'pro',
          diarizationEnabled: true,
        },
      },
      file_example: {
        summary: 'Пример расшифровки загруженного файла',
        description:
          'При использовании этого варианта поле file отправляется как binary.',
        value: {
          model: 'v2_rnnt',
          punctuationMode: 'basic',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь выполнения',
    type: TaskResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Неавторизованный запрос (отсутствует JWT)',
  })
  @ApiResponse({ status: 400, description: 'Неверные параметры запроса' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 100 * 1024 * 1024 }, // 100 МБ
      storage: diskStorage({
        destination: './uploads',
        filename: (req, file, cb) => {
          const randomName = randomUUID();
          cb(null, `${randomName}${extname(file.originalname)}`);
        },
      }),
    }),
  )
  async submitTask(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateTaskDto,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const tokenId = req.user.tokenId;
    const task = await this.tasksService.create(dto, tokenId, file?.path);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Загрузка файла для транскрибации (обратная совместимость)
   */
  @Post('transcribe/file')
  @ApiOperation({
    summary: 'Транскрибация файла (обратная совместимость)',
    description:
      'Аналог /submit, но сохраняет совместимость с форматом старого Python API. ' +
      'Принимает файл через form-data и параметры в snake_case формате. Возвращает созданную задачу (ID и статус PENDING).\n\n' +
      '**Параметры тела запроса (form-data):**\n' +
      '- `file` (binary, **обязательный**): Сам аудиофайл для расшифровки. Отправляется через multipart/form-data.\n' +
      '- `model` (string, *необязательный*): Название модели GigaAM для распознавания речи (например, `v2_rnnt`, `v3_ctc` и т.д.).\n' +
      '- `punctuation_mode` (string, *необязательный*): Включение восстановления пунктуации. Возможные значения: `basic` (по умолчанию), `pro`.\n' +
      '- `diarization_enabled` (boolean, *необязательный*): Флаг для разделения текста по разным говорящим спикерам. Варианты: `true` или `false`.\n' +
      '- `speaker_mode` (string, *необязательный*): Стратегия определения количества спикеров, если диаризация включена. Возможные значения: `fixed_2` (по умолчанию) или `auto`.\n' +
      '- `num_speakers` (number, *необязательный*): Точное ожидаемое число спикеров. Целое число (например, 2 или 3).\n' +
      '- `max_speakers` (number, *необязательный*): Верхний лимит максимального количества разных голосов на записи для диаризатора. Целое число.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'Аудиофайл и параметры транскрибации (snake_case)',
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Аудиофайл для транскрибации',
        },
        model: {
          type: 'string',
          example: 'v2_rnnt',
          description: 'Модель для транскрибации',
        },
        punctuation_mode: {
          type: 'string',
          example: 'basic',
          description: 'Режим пунктуации',
        },
        diarization_enabled: {
          type: 'boolean',
          example: true,
          description: 'Включить диаризацию',
        },
        speaker_mode: {
          type: 'string',
          example: 'fixed_2',
          description: 'Режим определения спикеров',
        },
        num_speakers: {
          type: 'number',
          example: 2,
          description: 'Точное количество спикеров (если известно)',
        },
        max_speakers: {
          type: 'number',
          example: 5,
          description: 'Максимальное количество спикеров (если известно)',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь',
    type: TaskResponseDto,
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 100 * 1024 * 1024 }, // 100 МБ
      storage: diskStorage({
        destination: './uploads',
        filename: (req, file, cb) => {
          const randomName = randomUUID();
          cb(null, `${randomName}${extname(file.originalname)}`);
        },
      }),
    }),
  )
  async transcribeFileDirect(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: any, // Получаем параметры из Form
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const tokenId = req.user.tokenId;
    // Мапим snake_case в camelCase если нужно, или передаем как есть если TasksService поймет
    const taskDto: CreateTaskDto = {
      model: dto.model,
      punctuationMode: dto.punctuation_mode || 'basic',
      diarizationEnabled:
        dto.diarization_enabled === 'true' || dto.diarization_enabled === true,
      speakerMode: dto.speaker_mode || 'fixed_2',
      numSpeakers: dto.num_speakers ? Number(dto.num_speakers) : undefined,
      maxSpeakers: dto.max_speakers ? Number(dto.max_speakers) : undefined,
    };
    const task = await this.tasksService.create(taskDto, tokenId, file?.path);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Транскрибация по URL (обратная совместимость)
   */
  @Post('transcribe/url')
  @ApiOperation({
    summary: 'Транскрибация по URL (обратная совместимость)',
    description:
      'Создание задачи транскрибации путем передачи ссылки на аудиофайл. ' +
      'Ожидает JSON объект с параметрами в формате snake_case. Возвращает ID и статус созданной задачи (объект TaskResponseDto).\n\n' +
      '**Параметры тела запроса (JSON):**\n' +
      '- `audio_url` (string, **обязательный**): Прямая открытая HTTP/HTTPS ссылка на аудиофайл для расшифровки.\n' +
      '- `model` (string, *необязательный*): Модель нейросети для расшифровки (пример: `v2_rnnt`, `v3_rnnt`).\n' +
      '- `punctuation_mode` (string, *необязательный*): Режим расстановки знаков препинания в итоговом тексте. Значения: `basic` (по умолчанию) или `pro`.\n' +
      '- `diarization_enabled` (boolean, *необязательный*): Активация функции разделения речи по голосам спикеров. Значения: `true` или `false`.\n' +
      '- `speaker_mode` (string, *необязательный*): Настройка алгоритма спикеров (например, режим `fixed_2` или `auto`).\n' +
      '- `num_speakers` (number, *необязательный*): Точное количество говорящих в аудио (явно передается целочисленным значением, например 2).\n' +
      '- `max_speakers` (number, *необязательный*): Максимально допустимое количество говорящих спикеров (целое число).',
  })
  @ApiBody({
    description: 'URL аудиофайла и параметры (snake_case)',
    schema: {
      type: 'object',
      properties: {
        audio_url: {
          type: 'string',
          example: 'https://example.com/audio.mp3',
          description: 'Путь или URL до аудиофайла',
        },
        model: {
          type: 'string',
          example: 'v3_rnnt',
          description: 'Модель для транскрибации',
        },
        punctuation_mode: {
          type: 'string',
          example: 'basic',
          description: 'Режим пунктуации',
        },
        diarization_enabled: {
          type: 'boolean',
          example: true,
          description: 'Включить диаризацию',
        },
        speaker_mode: {
          type: 'string',
          example: 'fixed_2',
          description: 'Режим определения спикеров',
        },
        num_speakers: {
          type: 'number',
          example: 2,
          description: 'Точное количество спикеров (если известно)',
        },
        max_speakers: {
          type: 'number',
          example: 5,
          description: 'Максимальное количество спикеров (если известно)',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Задача успешно создана и поставлена в очередь',
    type: TaskResponseDto,
  })
  async transcribeUrlDirect(
    @Body() dto: any,
    @Request() req: AuthenticatedRequest,
  ): Promise<TaskResponseDto> {
    const tokenId = req.user.tokenId;
    const taskDto: CreateTaskDto = {
      audioUrl: dto.audio_url,
      model: dto.model,
      punctuationMode: dto.punctuation_mode || 'basic',
      diarizationEnabled:
        dto.diarization_enabled === 'true' || dto.diarization_enabled === true,
      speakerMode: dto.speaker_mode || 'fixed_2',
      numSpeakers: dto.num_speakers ? parseInt(dto.num_speakers) : undefined,
      maxSpeakers: dto.max_speakers ? parseInt(dto.max_speakers) : undefined,
    };
    const task = await this.tasksService.create(taskDto, tokenId);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Получает детальную информацию о конкретной задаче
   */
  @Get('task/:taskId')
  @ApiOperation({
    summary: 'Получить детали задачи',
    description:
      'Возвращает текущее состояние (статус, прогресс в процентах, ошибки), ' +
      'а также итоговый текст `transcriptText` (если задача выполнена) по переданному taskId.',
  })
  @ApiResponse({
    status: 200,
    description: 'Детальная информация о задаче с историей событий',
    type: TaskResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Задача с таким ID не найдена' })
  @ApiResponse({ status: 401, description: 'Неавторизованный запрос' })
  async getTask(@Param('taskId') taskId: string): Promise<TaskResponseDto> {
    const task = await this.tasksService.findOne(taskId);
    return Object.assign(new TaskResponseDto(), task);
  }

  /**
   * Возвращает пагинированную историю задач текущего пользователя
   */
  @Get('history')
  @ApiOperation({
    summary: 'История задач профиля',
    description:
      'Возвращает список всех задач, запущенных текущим пользователем/токеном, с пагинацией. ' +
      'Полезно для построения таблицы истории расшифровок в личном кабинете.',
  })
  @ApiResponse({
    status: 200,
    description: 'Пагинированный список задач текущего пользователя',
    type: TasksPaginateDto,
  })
  async getHistory(
    @Request() req: AuthenticatedRequest,
    @Query() filters: FiltersDto,
  ): Promise<TasksPaginateDto> {
    const tokenId = req.user.tokenId;
    const { tasks, total } = await this.tasksService.getTasksByToken(
      tokenId,
      filters,
    );
    return {
      data: tasks.map((t) => Object.assign(new TaskResponseDto(), t)),
      total,
    };
  }

  /**
   * Получает общую статистику по всем задачам
   */
  @Get('stats')
  @ApiOperation({
    summary: 'Общая статистика (для дашборда)',
    description:
      'Возвращает сводные данные по всей платформе (или доступным пользователю задачам). ' +
      'Сколько всего задач загружено, сколько в процессе, сколько успешно/с ошибкой.',
  })
  @ApiResponse({
    status: 200,
    description: 'Общее количество задач по различным статусам',
    type: TaskStatsResponseDto,
  })
  async getStats(): Promise<TaskStatsResponseDto> {
    const stats = await this.tasksService.getStatistics();
    return Object.assign(new TaskStatsResponseDto(), stats);
  }

  /**
   * Легковесный эндпоинт для мониторинга: только активные задачи + статистика
   */
  @Get('monitoring')
  @ApiOperation({
    summary: 'Сводка для мониторинга',
    description:
      'Возвращает активные задачи (PENDING + PROCESSING) и агрегированную статистику по статусам. ' +
      'Оптимизирован для частого поллинга: кэшируется на 2 сек, не загружает завершённые задачи.',
  })
  @ApiResponse({
    status: 200,
    description: 'Активные задачи и статистика',
    type: MonitoringSummaryDto,
  })
  async getMonitoringSummary(): Promise<MonitoringSummaryDto> {
    return this.tasksService.getMonitoringSummary();
  }

  /**
   * Получить все задачи для мониторинга (без фильтра по токену)
   */
  @Get('all')
  @ApiOperation({
    summary: 'Все задачи для мониторинга',
    description:
      'Возвращает все задачи в системе с пагинацией. Без фильтра по токену.',
  })
  @ApiResponse({
    status: 200,
    description: 'Список всех задач',
    type: TasksPaginateDto,
  })
  async getAllTasks(@Query() filters: FiltersDto): Promise<TasksPaginateDto> {
    const { tasks, total } =
      await this.tasksService.getAllTasksForMonitoring(filters);
    return {
      data: tasks.map((t) => ({
        ...t,
        tokenName: (t as any).token?.name,
      })) as any,
      total,
    };
  }
}
