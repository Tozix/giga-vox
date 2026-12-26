import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GlobalRole } from '../../common/models/global-role.enum';
import { RolesGuard } from './roles.guard';

function createContext(user?: { type?: string }): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  let reflector: Reflector;
  let guard: RolesGuard;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  it('allows access when no @Roles metadata is set', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValueOnce(undefined);
    expect(guard.canActivate(createContext({ type: 'api' }))).toBe(true);
  });

  it('allows admin user for GlobalRole.ADMIN', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce([GlobalRole.ADMIN]);
    expect(guard.canActivate(createContext({ type: 'admin' }))).toBe(true);
  });

  it('denies API token user for GlobalRole.ADMIN', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce([GlobalRole.ADMIN]);
    expect(guard.canActivate(createContext({ type: 'api' }))).toBe(false);
  });

  it('denies unauthenticated request when roles are required', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce([GlobalRole.ADMIN]);
    expect(guard.canActivate(createContext(undefined))).toBe(false);
  });
});
