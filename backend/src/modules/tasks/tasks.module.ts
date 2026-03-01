import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TokensModule } from '../tokens/tokens.module';
import { InternalController } from './internal.controller';
import { TasksService } from './services/tasks.service';
import { TasksController } from './tasks.controller';

@Module({
  imports: [ScheduleModule.forRoot(), TokensModule],
  providers: [TasksService],
  controllers: [TasksController, InternalController],
  exports: [TasksService],
})
export class TasksModule {}
