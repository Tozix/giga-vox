import { forwardRef, Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TasksModule } from '../tasks/tasks.module';
import { TaskScheduler } from './services/task.scheduler';
import { WorkersGateway } from './services/workers.gateway';
import { WorkersService } from './services/workers.service';
import { WorkersController } from './workers.controller';

@Module({
  imports: [forwardRef(() => TasksModule), ScheduleModule.forRoot()],
  providers: [WorkersService, WorkersGateway, TaskScheduler],
  controllers: [WorkersController],
  exports: [WorkersService, WorkersGateway],
})
export class WorkersModule {}
