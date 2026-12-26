import { ALLOWED_AUDIO_EXTENSIONS } from '../../modules/tasks/utils/audio-upload';
import {
  DEFAULT_MAX_AUDIO_DURATION_SECONDS,
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
  getServerLimits,
  MAX_TASK_ATTEMPTS,
  TASK_LEASE_TIMEOUT_SECONDS,
  UPLOAD_RETENTION_HOURS,
} from './server-limits';

describe('getServerLimits', () => {
  it('returns safe defaults when env variables are not set', () => {
    const limits = getServerLimits({});

    expect(limits).toEqual({
      rateLimitWindowSeconds: DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
      rateLimitTtlMs: DEFAULT_RATE_LIMIT_WINDOW_SECONDS * 1000,
      rateLimitMaxRequests: DEFAULT_RATE_LIMIT_MAX_REQUESTS,
      maxFileSizeMb: DEFAULT_MAX_FILE_SIZE_MB,
      maxAudioDurationSeconds: DEFAULT_MAX_AUDIO_DURATION_SECONDS,
      taskLeaseTimeoutSeconds: TASK_LEASE_TIMEOUT_SECONDS,
      maxTaskAttempts: MAX_TASK_ATTEMPTS,
      uploadRetentionHours: UPLOAD_RETENTION_HOURS,
      supportedAudioFormats: [
        'aac',
        'amr',
        'flac',
        'm4a',
        'mp3',
        'mp4',
        'oga',
        'ogg',
        'opus',
        'wav',
        'webm',
        'wma',
      ],
    });
  });

  it('reads positive integer overrides from env and derives rateLimitTtlMs', () => {
    const limits = getServerLimits({
      RATE_LIMIT_TTL_SEC: '30',
      RATE_LIMIT_MAX_REQUESTS: '240',
      MAX_AUDIO_UPLOAD_MB: '512',
      MAX_AUDIO_DURATION_SEC: '3600',
    });

    expect(limits.rateLimitWindowSeconds).toBe(30);
    expect(limits.rateLimitTtlMs).toBe(30_000);
    expect(limits.rateLimitMaxRequests).toBe(240);
    expect(limits.maxFileSizeMb).toBe(512);
    expect(limits.maxAudioDurationSeconds).toBe(3600);
  });

  it('falls back to defaults for invalid, zero, negative, or malformed env values', () => {
    const limits = getServerLimits({
      RATE_LIMIT_TTL_SEC: '0',
      RATE_LIMIT_MAX_REQUESTS: '-10',
      MAX_AUDIO_UPLOAD_MB: '200mb',
      MAX_AUDIO_DURATION_SEC: '12.5',
    });

    expect(limits.rateLimitWindowSeconds).toBe(
      DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
    );
    expect(limits.rateLimitTtlMs).toBe(
      DEFAULT_RATE_LIMIT_WINDOW_SECONDS * 1000,
    );
    expect(limits.rateLimitMaxRequests).toBe(DEFAULT_RATE_LIMIT_MAX_REQUESTS);
    expect(limits.maxFileSizeMb).toBe(DEFAULT_MAX_FILE_SIZE_MB);
    expect(limits.maxAudioDurationSeconds).toBe(
      DEFAULT_MAX_AUDIO_DURATION_SECONDS,
    );
  });

  it('derives supportedAudioFormats from ALLOWED_AUDIO_EXTENSIONS without dots and sorted', () => {
    const limits = getServerLimits({});
    const expected = Array.from(ALLOWED_AUDIO_EXTENSIONS, (ext) =>
      ext.replace(/^\./, ''),
    ).sort();

    expect(limits.supportedAudioFormats).toEqual(expected);
    expect(limits.supportedAudioFormats.every((f) => !f.startsWith('.'))).toBe(
      true,
    );
  });
});
