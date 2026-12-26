import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  let strategy: JwtStrategy;
  let prismaMock: { token: { findUnique: jest.Mock } };

  beforeEach(() => {
    prismaMock = {
      token: {
        findUnique: jest.fn(),
      },
    };
    const configMock = {
      getOrThrow: jest.fn().mockReturnValue('test-jwt-secret'),
    } as unknown as ConfigService;

    strategy = new JwtStrategy(
      configMock,
      prismaMock as unknown as PrismaService,
    );
  });

  it('authenticates admin payload without querying tokens table', async () => {
    const user = await strategy.validate({
      type: 'admin',
      username: 'root',
      tokenId: null,
    });

    expect(user).toEqual({
      tokenId: null,
      username: 'root',
      type: 'admin',
    });
    expect(prismaMock.token.findUnique).not.toHaveBeenCalled();
  });

  it('authenticates active API token from DB', async () => {
    prismaMock.token.findUnique.mockResolvedValueOnce({
      id: 'tok-1',
      isActive: true,
      name: 'CRM',
    });

    const user = await strategy.validate({
      type: 'api',
      tokenId: 'tok-1',
      username: 'CRM',
    });

    expect(user).toEqual({
      tokenId: 'tok-1',
      username: 'CRM',
      type: 'api',
    });
  });

  it('rejects revoked (isActive=false) API token with 401', async () => {
    prismaMock.token.findUnique.mockResolvedValueOnce({
      id: 'tok-revoked',
      isActive: false,
      name: 'Old',
    });

    await expect(
      strategy.validate({ type: 'api', tokenId: 'tok-revoked' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects deleted API token (null) with 401', async () => {
    prismaMock.token.findUnique.mockResolvedValueOnce(null);

    await expect(
      strategy.validate({ type: 'api', tokenId: 'tok-missing' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
