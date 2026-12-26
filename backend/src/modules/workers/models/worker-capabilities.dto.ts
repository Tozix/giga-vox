import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type WorkerDiarizationReason =
  'disabled_at_build' | 'disabled_by_config' | 'models_missing' | 'init_failed';

export type ClusterDiarizationReason =
  'disabled_by_feature_flag' | 'no_online_workers' | 'no_capable_worker';

export interface WorkerCapabilities {
  engine: string;
  runtime: string;
  device: string;
  models: string[];
  default_model: string;
  diarization: boolean;
  diarization_build: boolean;
  diarization_enabled: boolean;
  diarization_reason: string | null;
  voiceprints: boolean;
  vad: string;
  max_concurrent_jobs: number;
}

export interface WorkerResources {
  active_jobs: number;
  max_queue: number;
  max_concurrent_jobs: number;
  cpu_cores: number;
  onnx_threads: number;
  ffmpeg_threads: number;
  mem_total_mb: number;
  mem_rss_mb: number;
  mem_pct: number;
  uptime_sec: number;
}

export class ClusterCapabilitiesDto {
  @ApiProperty({ description: 'Количество онлайн-воркеров', example: 1 })
  onlineWorkers: number;

  @ApiProperty({ description: 'Общее число слотов обработки', example: 1 })
  totalSlots: number;

  @ApiProperty({ description: 'Свободные слоты обработки', example: 1 })
  availableSlots: number;

  @ApiProperty({
    description: 'Доступна ли диаризация в кластере прямо сейчас',
    example: false,
  })
  diarizationAvailable: boolean;

  @ApiProperty({
    description: 'Включён ли глобальный feature-flag диаризации',
    example: false,
  })
  diarizationFeatureEnabled: boolean;

  @ApiPropertyOptional({
    description: 'Причина недоступности диаризации (null если доступна)',
    enum: [
      'disabled_by_feature_flag',
      'no_online_workers',
      'no_capable_worker',
    ],
    nullable: true,
    example: 'disabled_by_feature_flag',
  })
  diarizationReason: ClusterDiarizationReason | null;

  @ApiProperty({
    description: 'Доступные ASR-модели кластера',
    type: [String],
    example: ['v4_rnnt'],
  })
  models: string[];

  @ApiProperty({
    description: 'ASR-модель по умолчанию',
    example: 'v4_rnnt',
  })
  defaultModel: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNumber(
  obj: Record<string, unknown>,
  keys: string[],
  fallback = 0,
): number {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return fallback;
}

export function parseWorkerCapabilities(
  raw: unknown,
): WorkerCapabilities | null {
  if (!isRecord(raw)) {
    return null;
  }

  const models = Array.isArray(raw.models)
    ? raw.models.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    engine: typeof raw.engine === 'string' ? raw.engine : 'sherpa-onnx',
    runtime: typeof raw.runtime === 'string' ? raw.runtime : 'go',
    device: typeof raw.device === 'string' ? raw.device : 'cpu',
    models,
    default_model:
      typeof raw.default_model === 'string' ? raw.default_model : 'v4_rnnt',
    diarization: raw.diarization === true,
    diarization_build: raw.diarization_build === true,
    diarization_enabled: raw.diarization_enabled === true,
    diarization_reason:
      typeof raw.diarization_reason === 'string'
        ? raw.diarization_reason
        : null,
    voiceprints: raw.voiceprints === true,
    vad: typeof raw.vad === 'string' ? raw.vad : 'silero',
    max_concurrent_jobs: readNumber(raw, ['max_concurrent_jobs'], 1),
  };
}

export function parseWorkerResources(raw: unknown): WorkerResources | null {
  if (!isRecord(raw)) {
    return null;
  }

  const maxConcurrentJobs = readNumber(
    raw,
    ['max_concurrent_jobs', 'maxConcurrentJobs', 'max_queue', 'maxQueue'],
    1,
  );
  const maxQueue = readNumber(
    raw,
    ['max_queue', 'maxQueue', 'max_concurrent_jobs'],
    maxConcurrentJobs,
  );

  return {
    active_jobs: readNumber(raw, ['active_jobs', 'activeJobs'], 0),
    max_queue: maxQueue,
    max_concurrent_jobs: maxConcurrentJobs,
    cpu_cores: readNumber(raw, ['cpu_cores', 'cpuCores', 'capacityCpu'], 0),
    onnx_threads: readNumber(raw, ['onnx_threads', 'onnxThreads'], 0),
    ffmpeg_threads: readNumber(raw, ['ffmpeg_threads', 'ffmpegThreads'], 0),
    mem_total_mb: readNumber(
      raw,
      ['mem_total_mb', 'memTotalMb', 'capacityMemMb'],
      0,
    ),
    mem_rss_mb: readNumber(raw, ['mem_rss_mb', 'memRssMb'], 0),
    mem_pct: readNumber(raw, ['mem_pct', 'memPct'], 0),
    uptime_sec: readNumber(raw, ['uptime_sec', 'uptimeSec'], 0),
  };
}
