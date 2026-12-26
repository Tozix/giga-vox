import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GlobalRole } from '../../common/models/global-role.enum';
import type { AuthenticatedRequest } from '../../modules/auth/models/authenticated-request.interface';
import { ROLES_KEY } from '../decorators/roles.decorator';

const USER_TYPE_TO_ROLE: Record<string, GlobalRole> = {
  admin: GlobalRole.ADMIN,
  user: GlobalRole.USER,
  worker: GlobalRole.WORKER,
};

/**
 * Guard проверки ролей, заданных декоратором @Roles(...).
 * Сопоставляет user.type === 'admin' с GlobalRole.ADMIN.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<
      GlobalRole[] | undefined
    >(ROLES_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request?.user;
    if (!user || typeof user.type !== 'string') {
      return false;
    }

    const mappedRole = USER_TYPE_TO_ROLE[user.type.toLowerCase()];
    if (!mappedRole) {
      return false;
    }

    return requiredRoles.includes(mappedRole);
  }
}
