import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { FiltersDto } from '../../../common/models/filters.dto';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { CreateTokenDto } from '../models/create-token.dto';
import { UpdateTokenDto } from '../models/update-token.dto';

/**
 * Сервис для управления API токенами.
 * Реализует CRUD операции и логику генерации JWT-токенов с бессрочным сроком жизни.
 */
@Injectable()
export class TokensService {
  private readonly logger = new Logger(TokensService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Создает новый API токен (JWT с бессрочным сроком жизни).
   */
  async create(dto: CreateTokenDto) {
    const name = dto.name || `Token ${new Date().toISOString()}`;
    const placeholder = crypto.randomBytes(16).toString('hex');

    this.logger.log(`Создание нового токена: ${name}`);

    const record = await this.prisma.token.create({
      data: {
        token: placeholder,
        name,
        isActive: true,
      },
    });

    const jwt = this.jwtService.sign(
      {
        type: 'api',
        tokenId: record.id,
        username: name,
      },
      { expiresIn: '999999d' }, // дней — по сути бессрочно
    );

    return this.prisma.token.update({
      where: { id: record.id },
      data: { token: jwt },
    });
  }

  /**
   * Возвращает список всех токенов с учетом фильтров.
   */
  async findAll(filters: FiltersDto) {
    const { page = 1, limit = 50, search } = filters;
    const skip = (page - 1) * limit;

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { token: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [data, total] = await Promise.all([
      this.prisma.token.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.token.count({ where }),
    ]);

    return { data, total };
  }

  /**
   * Находит один токен по ID.
   */
  async findOne(id: string) {
    const token = await this.prisma.token.findUnique({
      where: { id },
    });

    if (!token) {
      throw new NotFoundException(`Токен с ID ${id} не найден`);
    }

    return token;
  }

  /**
   * Обновляет данные токена.
   */
  async update(id: string, dto: UpdateTokenDto) {
    await this.findOne(id);

    return this.prisma.token.update({
      where: { id },
      data: {
        name: dto.name,
        isActive: dto.isActive,
      },
    });
  }

  /**
   * Удаляет токен (физическое удаление).
   */
  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.token.delete({
      where: { id },
    });
    return { success: true };
  }

  /**
   * Получает статистику использования токена.
   */
  async getStatistics(id: string) {
    const token = await this.prisma.token.findUnique({
      where: { id },
      include: {
        statistics: {
          orderBy: { date: 'desc' },
          take: 30, // Последние 30 дней
        },
        _count: {
          select: { tasks: true },
        },
      },
    });

    if (!token) {
      throw new NotFoundException(`Токен с ID ${id} не найден`);
    }

    const completedTasks = await this.prisma.transcriptionTask.count({
      where: {
        tokenId: id,
        status: 'COMPLETED',
      },
    });

    return {
      total_requests: token.statistics.reduce(
        (sum, s) => sum + s.requestsCount,
        0,
      ),
      total_audio_minutes: token.statistics.reduce(
        (sum, s) => sum + s.audioMinutes,
        0,
      ),
      total_text_characters: token.statistics.reduce(
        (sum, s) => sum + s.textCharacters,
        0,
      ),
      total_tasks: token._count.tasks,
      completed_tasks: completedTasks,
      daily_statistics: token.statistics.map((s) => ({
        date: s.date.toISOString(),
        requests: s.requestsCount,
        audio_minutes: s.audioMinutes,
        text_characters: s.textCharacters,
      })),
    };
  }

  /**
   * Обновляет статистику использования токена (вызывается при завершении задачи)
   */
  async updateStatistics(
    tokenId: string,
    durationSeconds: number,
    textLength: number,
  ) {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    // Поскольку в Prisma schema.prisma нет уникального ключа для (tokenId, date),
    // используем find + create/update
    const stats = await this.prisma.tokenStatistics.findFirst({
      where: { tokenId, date: today },
    });

    if (stats) {
      return this.prisma.tokenStatistics.update({
        where: { id: stats.id },
        data: {
          requestsCount: { increment: 1 },
          audioMinutes: { increment: durationSeconds / 60.0 },
          textCharacters: { increment: textLength },
        },
      });
    } else {
      return this.prisma.tokenStatistics.create({
        data: {
          tokenId,
          date: today,
          requestsCount: 1,
          audioMinutes: durationSeconds / 60.0,
          textCharacters: textLength,
        },
      });
    }
  }
}
