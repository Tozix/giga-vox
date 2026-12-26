import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { timingSafeCompare } from '../../../core/utils/crypto.util';

/**
 * Сервис аутентификации и работы с JWT токенами
 */
@Injectable()
export class AuthService {
  constructor(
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
   * (константное по времени сравнение через crypto.timingSafeEqual)
   */
  validateAdmin(
    username: string,
    pass: string,
  ): { username: string; type: string } | null {
    const adminUsername = this.config.getOrThrow<string>('ADMIN_USERNAME');
    const adminPassword = this.config.getOrThrow<string>('ADMIN_PASSWORD');
    const usernameMatches = timingSafeCompare(username, adminUsername);
    const passwordMatches = timingSafeCompare(pass, adminPassword);
    if (usernameMatches && passwordMatches) {
      return { username: adminUsername, type: 'admin' };
    }
    return null;
  }

  /**
   * Создает JWT токен для авторизованного пользователя
   */
  login(user: { username: string; type: string }): { access_token: string } {
    const payload = {
      username: user.username,
      type: user.type,
      sub: 'admin-id',
      tokenId: null,
    };
    return {
      access_token: this.jwtService.sign(payload),
    };
  }
}
