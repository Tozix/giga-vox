import { registerAs } from '@nestjs/config';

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
    url: process.env.DATABASE_URL,
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'super-secret-key',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  },
  admin: {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin',
  },
}));
