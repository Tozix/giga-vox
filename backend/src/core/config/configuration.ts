import { registerAs } from '@nestjs/config';

const getRequiredEnv = (key: string): string => {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Переменная окружения ${key} обязательна`);
  }
  return value;
};

/**
 * Основная конфигурация приложения.
 * Собирает переменные окружения в структурированный объект.
 */
export default registerAs('app', () => ({
  port: parseInt(process.env.PORT || '3000', 10),
  apiPublicUrl:
    process.env.API_PUBLIC_URL ||
    process.env.BASE_URL ||
    'http://localhost:3000',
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
}));
