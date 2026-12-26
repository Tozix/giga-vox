import { createHash, timingSafeEqual } from 'crypto';
import * as path from 'path';

/**
 * Константное по времени сравнение строк через SHA-256 + crypto.timingSafeEqual.
 * Защищает от timing-атак и не зависит от длины сравниваемых строк.
 */
export function timingSafeCompare(
  actual: string | undefined | null,
  expected: string | undefined | null,
): boolean {
  if (!actual || !expected) {
    return false;
  }
  const actualDigest = createHash('sha256').update(actual, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

/**
 * Извлекает Bearer-токен из заголовка Authorization.
 */
export function extractBearerToken(
  header: string | string[] | undefined,
): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Проверяет, что путь к файлу строго находится внутри разрешённого корневого каталога.
 * Защищает от path traversal (../ и т.п.).
 */
export function isPathInsideDir(filePath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedFile = path.resolve(filePath);
  return resolvedFile.startsWith(`${resolvedRoot}${path.sep}`);
}
