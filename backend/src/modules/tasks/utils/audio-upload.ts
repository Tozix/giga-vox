import { BadRequestException } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { getServerLimits } from '../../../core/config/server-limits';

export const ALLOWED_AUDIO_EXTENSIONS = new Set<string>([
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.flac',
  '.webm',
  '.aac',
  '.opus',
  '.mp4',
  '.wma',
  '.amr',
  '.oga',
]);

const ALLOWED_NON_AUDIO_MIMES = new Set<string>([
  'video/webm',
  'video/mp4',
  'application/ogg',
  'application/octet-stream',
]);

export const AUDIO_EXTENSION_TO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.aac': 'audio/aac',
  '.wma': 'audio/x-ms-wma',
  '.amr': 'audio/amr',
};

export interface UploadFileMeta {
  originalname: string;
  mimetype: string;
}

export function audioFileFilter(
  _req: unknown,
  file: UploadFileMeta,
  cb: (error: Error | null, acceptFile: boolean) => void,
): void {
  const ext = extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase().split(';')[0].trim();

  const isAllowedExt = ALLOWED_AUDIO_EXTENSIONS.has(ext);
  const isAllowedMime =
    mime.startsWith('audio/') || ALLOWED_NON_AUDIO_MIMES.has(mime);

  if (isAllowedExt && isAllowedMime) {
    cb(null, true);
    return;
  }

  cb(
    new BadRequestException(
      `Неподдерживаемый формат файла (расширение: "${ext || 'нет'}", MIME: "${mime || 'нет'}"). ` +
        `Разрешены только аудиофайлы: ${[...ALLOWED_AUDIO_EXTENSIONS].join(', ')}`,
    ),
    false,
  );
}

export function createAudioUploadOptions(): MulterOptions {
  const uploadDir = process.env.UPLOAD_DIR || './uploads';
  const limits = getServerLimits();
  return {
    limits: { fileSize: limits.maxFileSizeMb * 1024 * 1024 },
    fileFilter: audioFileFilter,
    storage: diskStorage({
      destination: (_req, _file, cb) => {
        try {
          mkdirSync(uploadDir, { recursive: true });
          cb(null, uploadDir);
        } catch (err) {
          cb(err as Error, uploadDir);
        }
      },
      filename: (_req, file, cb) => {
        const randomName = randomUUID();
        cb(null, `${randomName}${extname(file.originalname).toLowerCase()}`);
      },
    }),
  };
}
