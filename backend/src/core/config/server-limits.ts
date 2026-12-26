import { ALLOWED_AUDIO_EXTENSIONS } from '../../modules/tasks/utils/audio-upload';

export const DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 60;
export const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 120;
export const DEFAULT_MAX_FILE_SIZE_MB = 200;
export const DEFAULT_MAX_AUDIO_DURATION_SECONDS = 7200;
export const TASK_LEASE_TIMEOUT_SECONDS = 1800;
export const MAX_TASK_ATTEMPTS = 3;
export const UPLOAD_RETENTION_HOURS = 24;

export interface ServerLimits {
  rateLimitWindowSeconds: number;
  rateLimitTtlMs: number;
  rateLimitMaxRequests: number;
  maxFileSizeMb: number;
  maxAudioDurationSeconds: number;
  taskLeaseTimeoutSeconds: number;
  maxTaskAttempts: number;
  uploadRetentionHours: number;
  supportedAudioFormats: string[];
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getSupportedAudioFormats(): string[] {
  return Array.from(ALLOWED_AUDIO_EXTENSIONS, (ext) =>
    ext.startsWith('.') ? ext.slice(1) : ext,
  ).sort();
}

/**
 * Единый источник правды для серверных лимитов (Throttler, Multer, OpenAPI, GET /api/v1/info).
 */
export function getServerLimits(
  env: NodeJS.ProcessEnv = process.env,
): ServerLimits {
  const rateLimitWindowSeconds = parsePositiveInt(
    env.RATE_LIMIT_TTL_SEC,
    DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
  );
  const rateLimitMaxRequests = parsePositiveInt(
    env.RATE_LIMIT_MAX_REQUESTS,
    DEFAULT_RATE_LIMIT_MAX_REQUESTS,
  );
  const maxFileSizeMb = parsePositiveInt(
    env.MAX_AUDIO_UPLOAD_MB,
    DEFAULT_MAX_FILE_SIZE_MB,
  );
  const maxAudioDurationSeconds = parsePositiveInt(
    env.MAX_AUDIO_DURATION_SEC,
    DEFAULT_MAX_AUDIO_DURATION_SECONDS,
  );

  return {
    rateLimitWindowSeconds,
    rateLimitTtlMs: rateLimitWindowSeconds * 1000,
    rateLimitMaxRequests,
    maxFileSizeMb,
    maxAudioDurationSeconds,
    taskLeaseTimeoutSeconds: TASK_LEASE_TIMEOUT_SECONDS,
    maxTaskAttempts: MAX_TASK_ATTEMPTS,
    uploadRetentionHours: UPLOAD_RETENTION_HOURS,
    supportedAudioFormats: getSupportedAudioFormats(),
  };
}
