import { BadRequestException } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';
import { extname } from 'path';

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
  return {
    limits: { fileSize: 100 * 1024 * 1024 }, // 100 МБ
    fileFilter: audioFileFilter,
    storage: diskStorage({
      destination: './uploads',
      filename: (_req, file, cb) => {
        const randomName = randomUUID();
        cb(null, `${randomName}${extname(file.originalname).toLowerCase()}`);
      },
    }),
  };
}
