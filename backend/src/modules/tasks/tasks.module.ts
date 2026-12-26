import { forwardRef, Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ScheduleModule } from '@nestjs/schedule';
import { TokensModule } from '../tokens/tokens.module';
import { WorkersModule } from '../workers/workers.module';
import { InternalController } from './internal.controller';
import { TasksService } from './services/tasks.service';
import { TasksController } from './tasks.controller';
import { createAudioUploadOptions } from './utils/audio-upload';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    MulterModule.registerAsync({
      useFactory: () => createAudioUploadOptions(),
    }),
    TokensModule,
    forwardRef(() => WorkersModule),
  ],
  providers: [TasksService],
  controllers: [TasksController, InternalController],
  exports: [TasksService],
})
export class TasksModule {}
