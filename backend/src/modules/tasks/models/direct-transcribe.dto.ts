import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
} from 'class-validator';
import {
  DEFAULT_ASR_MODEL,
  LEGACY_ASR_MODELS,
  SUPPORTED_ASR_MODELS,
  V4_ASR_MODELS,
} from './asr-models';

const parseOptionalBoolean = (value: unknown): unknown => {
  if (value === undefined || value === '') return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

const parseOptionalInt = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  }
  return value;
};

/**
 * Базовый DTO для обратной совместимости (snake_case поля).
 */
export class DirectTranscribeBaseDto {
  @ApiPropertyOptional({
    description:
      `Название модели ASR. Рекомендуемые (GigaAM v4): ${V4_ASR_MODELS.join(' | ')}. ` +
      `Устаревшие (legacy): ${LEGACY_ASR_MODELS.join(' | ')}`,
    default: DEFAULT_ASR_MODEL,
    example: DEFAULT_ASR_MODEL,
    enum: [...SUPPORTED_ASR_MODELS],
  })
  @IsString({ message: 'Название модели должно быть строкой' })
  @IsIn([...SUPPORTED_ASR_MODELS], {
    message: `Неподдерживаемая модель ASR. Доступные: ${SUPPORTED_ASR_MODELS.join(', ')}`,
  })
  @IsOptional()
  model?: string;

  @ApiPropertyOptional({
    description: 'Режим пунктуации',
    default: 'basic',
    example: 'basic',
  })
  @IsString({ message: 'Режим пунктуации должен быть строкой' })
  @IsOptional()
  punctuation_mode?: string;

  @ApiPropertyOptional({
    description: 'Включить диаризацию (разделение спикеров)',
    default: false,
    example: true,
  })
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean({ message: 'Флаг диаризации должен быть булевым значением' })
  @IsOptional()
  diarization_enabled?: boolean;

  @ApiPropertyOptional({
    description: 'Режим определения спикеров',
    default: 'fixed_2',
    example: 'fixed_2',
  })
  @IsString({ message: 'Режим спикера должен быть строкой' })
  @IsOptional()
  speaker_mode?: string;

  @ApiPropertyOptional({
    description: 'Точное количество спикеров (если известно)',
    example: 2,
  })
  @Transform(({ value }) => parseOptionalInt(value))
  @IsInt({ message: 'Количество спикеров должно быть целым числом' })
  @IsOptional()
  num_speakers?: number;

  @ApiPropertyOptional({
    description: 'Максимальное количество спикеров (если известно)',
    example: 5,
  })
  @Transform(({ value }) => parseOptionalInt(value))
  @IsInt({
    message: 'Максимальное количество спикеров должно быть целым числом',
  })
  @IsOptional()
  max_speakers?: number;
}

/**
 * DTO для POST /api/v1/transcription/transcribe/file (multipart/form-data, snake_case).
 */
export class DirectTranscribeFileDto extends DirectTranscribeBaseDto {
  @ApiPropertyOptional({
    type: 'string',
    format: 'binary',
    description: 'Аудиофайл для транскрибации',
  })
  @IsOptional()
  file?: unknown;
}

/**
 * DTO для POST /api/v1/transcription/transcribe/url (JSON, snake_case).
 */
export class DirectTranscribeUrlDto extends DirectTranscribeBaseDto {
  @ApiProperty({
    description: 'Прямая открытая HTTP/HTTPS ссылка на аудиофайл',
    example: 'https://example.com/audio.mp3',
  })
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_tld: false,
    },
    { message: 'Некорректный URL аудиофайла' },
  )
  audio_url: string;
}
