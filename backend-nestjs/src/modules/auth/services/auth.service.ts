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
      tokenId: 1, // Значение по умолчанию для администратора
    };
    return {
      access_token: this.jwtService.sign(payload),
    };
  }

  /**
   * Валидирует JWT токен и возвращает его payload
   */
  async validateToken(token: string): Promise<unknown> {
    try {
      return this.jwtService.verify(token);
    } catch (e) {
      return null;
    }
  }
}
