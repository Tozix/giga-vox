import { Request } from 'express';

/**
 * Интерфейс авторизованного запроса с данными пользователя из JWT
 */
export interface AuthenticatedRequest extends Request {
  user: {
    username: string;
    type: string;
    tokenId: string | null;
    [key: string]: unknown;
  };
}
