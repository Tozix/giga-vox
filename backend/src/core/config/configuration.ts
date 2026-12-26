import { registerAs } from '@nestjs/config';

const WEAK_JWT_SECRETS = new Set([
  'change_me_jwt_secret',
  'changeme',
  'secret',
  'jwt_secret',
  'default',
  'supersecret',
]);

const WEAK_NODE_TOKENS = new Set([
  'change_me_node_secret',
  'secret_node_token',
  'changeme',
  'secret',
  'node_token',
  'default',
]);

const WEAK_ADMIN_PASSWORDS = new Set([
  'admin',
  'changeme',
  'password',
  'change_me_admin_password',
  '123456',
  '12345678',
  'qwerty',
]);

const getRequiredEnv = (
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const value = env[key]?.trim();
  if (!value) {
    throw new Error(`Переменная окружения ${key} обязательна`);
  }
  return value;
};

/**
 * Fail-fast проверка секретов в production-окружении.
 */
export function validateSecuritySecrets(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.NODE_ENV !== 'production') {
    return;
  }

  const jwtSecret = getRequiredEnv('JWT_SECRET', env);
  if (jwtSecret.length < 24 || WEAK_JWT_SECRETS.has(jwtSecret.toLowerCase())) {
    throw new Error(
      'Небезопасный JWT_SECRET в production: требуется минимум 24 символа и не дефолтное значение',
    );
  }

  const nodeToken = getRequiredEnv('NODE_TOKEN', env);
  if (nodeToken.length < 24 || WEAK_NODE_TOKENS.has(nodeToken.toLowerCase())) {
    throw new Error(
      'Небезопасный NODE_TOKEN в production: требуется минимум 24 символа и не дефолтное значение',
    );
  }

  const adminPassword = getRequiredEnv('ADMIN_PASSWORD', env);
  if (
    adminPassword.length < 12 ||
    WEAK_ADMIN_PASSWORDS.has(adminPassword.toLowerCase())
  ) {
    throw new Error(
      'Небезопасный ADMIN_PASSWORD в production: требуется минимум 12 символов и не дефолтное значение',
    );
  }
}

/**
 * Основная конфигурация приложения.
 * Собирает переменные окружения в структурированный объект.
 */
export default registerAs('app', () => {
  validateSecuritySecrets(process.env);

  return {
    port: parseInt(process.env.PORT || '3000', 10),
    apiPublicUrl:
      process.env.API_PUBLIC_URL ||
      process.env.BASE_URL ||
      'http://localhost:3000',
    uploadDir: process.env.UPLOAD_DIR || './uploads',
    diarizationFeatureEnabled:
      process.env.DIARIZATION_FEATURE_ENABLED === 'true',
    nodeToken: process.env.NODE_TOKEN?.trim() || '',
    database: {
      url: getRequiredEnv('DATABASE_URL'),
    },
    jwt: {
      secret: getRequiredEnv('JWT_SECRET'),
      expiresIn: process.env.JWT_EXPIRES_IN || '24h',
    },
    admin: {
      username: getRequiredEnv('ADMIN_USERNAME'),
      password: getRequiredEnv('ADMIN_PASSWORD'),
    },
  };
});
