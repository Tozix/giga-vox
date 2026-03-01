import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../../core/prisma/prisma.service';

/**
 * Сервис аутентификации и работы с JWT токенами
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Хеширует пароль пользователя
   */
  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
  }

  /**
   * Проверяет соответствие пароля его хешу
   */
  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  /**
   * Валидирует учетные данные администратора на основе конфигурации
   */
  async validateAdmin(
    username: string,
    pass: string,
  ): Promise<{ username: string; type: string } | null> {
    const adminUsername = this.config.get<string>('ADMIN_USERNAME', 'admin');
    const adminPassword = this.config.get<string>('ADMIN_PASSWORD', 'admin');
    if (username === adminUsername && pass === adminPassword) {
      return { username: adminUsername, type: 'admin' };
    }
    return null;
  }

  /**
   * Создает JWT токен для авторизованного пользователя
   */
  async login(user: { username: string; type: string }) {
    const payload = {
      username: user.username,
      type: user.type,
      sub: 'admin-id',
      tokenId: null, // Администратор не привязан к конкретному API-токену по умолчанию
    };
    return {
      access_token: this.jwtService.sign(payload),
    };
  }

  /**
   * Проверяет JWT токен и возвращает payload или null
   */
  async validateToken(token: string): Promise<Record<string, unknown> | null> {
    try {
      const payload = this.jwtService.verify<Record<string, unknown>>(token);
      return payload ?? null;
    } catch {
      return null;
    }
  }
}
