import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TokensController } from './tokens.controller';
import { TokensService } from './services/tokens.service';

/**
 * Модуль для управления API токенами.
 * Предоставляет функционал для создания, обновления и анализа использования токенов.
 * Создаваемые токены — JWT с бессрочным сроком жизни (тот же JWT_SECRET, что и для логина).
 */
@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [TokensController],
  providers: [TokensService],
  exports: [TokensService],
})
export class TokensModule {}
