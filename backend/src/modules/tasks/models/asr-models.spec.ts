import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  DEFAULT_ASR_MODEL,
  LEGACY_ASR_MODELS,
  SUPPORTED_ASR_MODELS,
  V4_ASR_MODELS,
} from './asr-models';
import { CreateTaskDto } from './create-task.dto';
import {
  DirectTranscribeFileDto,
  DirectTranscribeUrlDto,
} from './direct-transcribe.dto';
import { audioFileFilter } from '../utils/audio-upload';

describe('ASR models registry & DTO validation', () => {
  it('uses v4_rnnt as default model and includes v4 + legacy models', () => {
    expect(DEFAULT_ASR_MODEL).toBe('v4_rnnt');
    expect(V4_ASR_MODELS).toEqual([
      'v4_rnnt',
      'v4_ctc',
      'multilingual_v2_rnnt',
    ]);
    for (const model of [...V4_ASR_MODELS, ...LEGACY_ASR_MODELS]) {
      expect(SUPPORTED_ASR_MODELS).toContain(model);
    }
  });

  it('accepts v4 and legacy models in CreateTaskDto', async () => {
    for (const model of [
      'v4_rnnt',
      'v4_ctc',
      'multilingual_v2_rnnt',
      'v3_rnnt',
      'v2_rnnt',
    ]) {
      const dto = plainToInstance(CreateTaskDto, {
        audioUrl: 'https://example.com/audio.mp3',
        model,
      });
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(errors).toHaveLength(0);
    }
  });

  it('rejects unsupported models in CreateTaskDto', async () => {
    const dto = plainToInstance(CreateTaskDto, {
      audioUrl: 'https://example.com/audio.mp3',
      model: 'unsupported_v99',
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.some((e) => e.property === 'model')).toBe(true);
  });

  it('accepts snake_case fields in DirectTranscribeFileDto under forbidNonWhitelisted', async () => {
    const dto = plainToInstance(DirectTranscribeFileDto, {
      model: 'v4_ctc',
      punctuation_mode: 'pro',
      diarization_enabled: 'true',
      speaker_mode: 'auto',
      num_speakers: '2',
      max_speakers: '4',
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors).toHaveLength(0);
    expect(dto.diarization_enabled).toBe(true);
    expect(dto.num_speakers).toBe(2);
    expect(dto.max_speakers).toBe(4);
  });

  it('rejects non-integer speaker counts in DirectTranscribeFileDto', async () => {
    for (const bad of ['2.5', '2abc', 2.5]) {
      const dto = plainToInstance(DirectTranscribeFileDto, {
        num_speakers: bad,
        max_speakers: bad,
      });
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(errors.some((e) => e.property === 'num_speakers')).toBe(true);
      expect(errors.some((e) => e.property === 'max_speakers')).toBe(true);
    }
  });

  it('validates audio_url and model in DirectTranscribeUrlDto', async () => {
    for (const audioUrl of [
      'https://example.com/sample.wav',
      'http://master:3000/api/internal/files/123',
    ]) {
      const valid = plainToInstance(DirectTranscribeUrlDto, {
        audio_url: audioUrl,
        model: 'multilingual_v2_rnnt',
        diarization_enabled: false,
      });
      const validErrors = await validate(valid, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(validErrors).toHaveLength(0);
    }

    for (const badUrl of ['not-a-url', 'ftp://example.com/audio.mp3']) {
      const invalid = plainToInstance(DirectTranscribeUrlDto, {
        audio_url: badUrl,
        model: 'bad_model',
      });
      const invalidErrors = await validate(invalid, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(invalidErrors.some((e) => e.property === 'audio_url')).toBe(true);
      expect(invalidErrors.some((e) => e.property === 'model')).toBe(true);
    }
  });
});

describe('audioFileFilter', () => {
  const runFilter = (originalname: string, mimetype: string) =>
    new Promise<{ error: Error | null; accepted: boolean }>((resolve) => {
      audioFileFilter({}, { originalname, mimetype }, (error, accepted) => {
        resolve({ error, accepted });
      });
    });

  it('allows valid audio extensions and MIME types', async () => {
    const cases: Array<[string, string]> = [
      ['voice.mp3', 'audio/mpeg'],
      ['CALL.WAV', 'audio/wav'],
      ['clip.webm', 'video/webm'],
      ['track.ogg', 'application/ogg'],
      ['recording.m4a', 'application/octet-stream'],
    ];
    for (const [name, mime] of cases) {
      const res = await runFilter(name, mime);
      expect(res.error).toBeNull();
      expect(res.accepted).toBe(true);
    }
  });

  it('rejects non-audio files with BadRequestException', async () => {
    const cases: Array<[string, string]> = [
      ['malware.exe', 'application/octet-stream'],
      ['notes.txt', 'text/plain'],
      ['fake.mp3', 'text/plain'],
      ['image.png', 'image/png'],
    ];
    for (const [name, mime] of cases) {
      const res = await runFilter(name, mime);
      expect(res.error).toBeInstanceOf(BadRequestException);
      expect(res.accepted).toBe(false);
    }
  });
});
