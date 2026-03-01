import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';

/**
 * Сервис для работы с Prisma Client.
 * В Prisma 7 необходимо использовать driver adapter.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly pool: Pool;

  constructor() {
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      throw new Error(
        'DATABASE_URL is not defined. Please check your .env file.',
      );
    }

    // Создаём пул подключений PostgreSQL с настройками
    const pool = new Pool({
      connectionString: databaseUrl,
      max: 30, // connection_limit
      connectionTimeoutMillis: 30000, // pool_timeout в миллисекундах
    });

    // Создаём адаптер Prisma для PostgreSQL
    const adapter = new PrismaPg(pool, {
      schema: 'public', // Указываем схему здесь
    });

    // Инициализируем Prisma Client с адаптером
    super({
      adapter,
    });

    this.pool = pool;
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onApplicationShutdown() {
    await this.$disconnect();
    await this.pool.end();
  }
}
