import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../../core/prisma/prisma.service';
import type { AuthenticatedUser } from '../models/authenticated-request.interface';

export interface JwtPayload {
  username?: string;
  type?: string;
  sub?: string;
  tokenId?: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (payload.type === 'admin') {
      return {
        tokenId: null,
        username: payload.username ?? 'admin',
        type: 'admin',
      };
    }

    if (payload.tokenId !== null && payload.tokenId !== undefined) {
      const token = await this.prisma.token.findUnique({
        where: { id: payload.tokenId },
        select: { id: true, isActive: true, name: true },
      });

      if (!token || !token.isActive) {
        throw new UnauthorizedException('Токен отозван или не найден');
      }

      return {
        tokenId: token.id,
        username: payload.username ?? token.name ?? 'api',
        type: payload.type ?? 'api',
      };
    }

    throw new UnauthorizedException('Некорректный JWT payload');
  }
}
