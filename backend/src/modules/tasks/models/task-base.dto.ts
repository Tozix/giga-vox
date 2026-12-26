import { ApiPropertyOptional } from '@nestjs/swagger';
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

/**
 * Базовый DTO для задачи транскрибации.
 * Form-data передаёт все поля строками — преобразуем в нужные типы.
 */
export class TaskBaseDto {
  @ApiPropertyOptional({
    description: 'URL аудиофайла',
    example: 'https://example.com/audio.mp3',
  })
  @IsUrl({}, { message: 'Некорректный URL аудиофайла' })
  @IsOptional()
  audioUrl?: string;

  @ApiPropertyOptional({
    description: 'Режим пунктуации',
    default: 'basic',
    example: 'pro',
  })
  @IsString({ message: 'Режим пунктуации должен быть строкой' })
  @IsOptional()
  punctuationMode?: string = 'basic';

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
    description: 'Включить диаризацию (разделение спикеров)',
    default: false,
  })
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean({ message: 'Флаг диаризации должен быть булевым значением' })
  @IsOptional()
  diarizationEnabled?: boolean = false;

  @ApiPropertyOptional({
    description: 'Режим спикера',
    default: 'fixed_2',
    example: 'fixed_2',
  })
  @IsString({ message: 'Режим спикера должен быть строкой' })
  @IsOptional()
  speakerMode?: string = 'fixed_2';

  @ApiPropertyOptional({ description: 'Количество спикеров', example: 2 })
  @Transform(({ value }) =>
    value !== undefined && value !== ''
      ? parseInt(String(value), 10)
      : undefined,
  )
  @IsInt({ message: 'Количество спикеров должно быть целым числом' })
  @IsOptional()
  numSpeakers?: number;

  @ApiPropertyOptional({
    description: 'Максимальное количество спикеров',
    example: 5,
  })
  @Transform(({ value }) =>
    value !== undefined && value !== ''
      ? parseInt(String(value), 10)
      : undefined,
  )
  @IsInt({ message: 'Число должно быть целым числом' })
  @IsOptional()
  maxSpeakers?: number;
}
