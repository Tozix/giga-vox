import { Module } from '@nestjs/common';
import { TokensService } from './services/tokens.service';
import { TokensController } from './tokens.controller';

/**
 * Модуль для управления API токенами.
 * Предоставляет функционал для создания, обновления и анализа использования токенов.
 */
@Module({
  controllers: [TokensController],
  providers: [TokensService],
  exports: [TokensService],
})
export class TokensModule {}
