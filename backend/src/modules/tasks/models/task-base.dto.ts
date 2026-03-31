import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, IsUrl } from 'class-validator';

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
      'Название модели ASR. Доступные варианты: v2_ctc | v2_rnnt | v3_ctc | v3_rnnt | v3_e2e_ctc | v3_e2e_rnnt',
    example: 'v2_rnnt',
  })
  @IsString({ message: 'Название модели должно быть строкой' })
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
