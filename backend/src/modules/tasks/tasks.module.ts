import { forwardRef, Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TokensModule } from '../tokens/tokens.module';
import { WorkersModule } from '../workers/workers.module';
import { InternalController } from './internal.controller';
import { TaskScheduler } from './services/task.scheduler';
import { TasksService } from './services/tasks.service';
import { TasksController } from './tasks.controller';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    forwardRef(() => WorkersModule),
    TokensModule,
  ],
  providers: [TasksService, TaskScheduler],
  controllers: [TasksController, InternalController],
  exports: [TasksService],
})
export class TasksModule {}
