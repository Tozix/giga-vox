import { SetMetadata } from '@nestjs/common';
import { GlobalRole } from '../../common/models/global-role.enum';

export const ROLES_KEY = 'roles';

/**
 * Декоратор для защиты роутов на основе ролей пользователей
 * @param roles Список разрешенных ролей
 */
export const Roles = (...roles: GlobalRole[]) => SetMetadata(ROLES_KEY, roles);
