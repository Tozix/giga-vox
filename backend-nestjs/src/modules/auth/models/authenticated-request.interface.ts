import { Request } from 'express';

/**
 * Интерфейс авторизованного запроса с данными пользователя из JWT
 */
export interface AuthenticatedRequest extends Request {
  user: {
    username: string;
    type: string;
    tokenId: number;
    [key: string]: unknown;
  };
}
