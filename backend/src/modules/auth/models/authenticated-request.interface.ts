import type { Request } from 'express';

export interface AuthenticatedUser {
  username: string;
  type: string;
  tokenId: string | null;
}

/**
 * Интерфейс авторизованного запроса с данными пользователя из JWT
 */
export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}
