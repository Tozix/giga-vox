const LOCALHOST_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export interface CorsOriginValidatorOptions {
  origins?: string;
  allowLocalhost?: boolean;
}

export type CorsOriginCallback = (err: Error | null, allow?: boolean) => void;

export type CorsOriginValidator = (
  origin: string | undefined,
  callback: CorsOriginCallback,
) => void;

const normalizeOrigin = (origin: string): string =>
  origin.trim().replace(/\/+$/, '');

export function parseCorsOrigins(raw?: string): string[] {
  if (!raw) return [];
  return (
    raw
      .split(',')
      .map((entry) => normalizeOrigin(entry))
      // Wildcard '*' игнорируется: при credentials: true отражение произвольного Origin небезопасно
      .filter((entry) => entry.length > 0 && entry !== '*')
  );
}

export function isOriginAllowed(
  origin: string | undefined,
  options?: CorsOriginValidatorOptions,
): boolean {
  // Клиенты без Origin (Python-воркеры, curl, server-to-server) всегда разрешены
  if (!origin) {
    return true;
  }

  const normalized = normalizeOrigin(origin);
  const rawOrigins =
    options?.origins !== undefined ? options.origins : process.env.CORS_ORIGINS;
  const allowedOrigins = parseCorsOrigins(rawOrigins);

  if (allowedOrigins.includes(normalized)) {
    return true;
  }

  const allowLocalhost =
    options?.allowLocalhost !== undefined
      ? options.allowLocalhost
      : process.env.NODE_ENV !== 'production';

  if (allowLocalhost && LOCALHOST_ORIGIN_REGEX.test(normalized)) {
    return true;
  }

  return false;
}

/**
 * Общий валидатор CORS-origin для HTTP (main.ts) и WebSocket (WorkersGateway).
 * Читает process.env.CORS_ORIGINS динамически, чтобы учитывать значения, загруженные ConfigModule.
 */
export function buildCorsOriginValidator(
  options?: CorsOriginValidatorOptions,
): CorsOriginValidator {
  return (origin: string | undefined, callback: CorsOriginCallback): void => {
    callback(null, isOriginAllowed(origin, options));
  };
}
