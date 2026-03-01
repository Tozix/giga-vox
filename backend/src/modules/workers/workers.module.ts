import { forwardRef, Module } from '@nestjs/common';
import { TasksModule } from '../tasks/tasks.module';
import { WorkersGateway } from './services/workers.gateway';
import { WorkersService } from './services/workers.service';
import { WorkersController } from './workers.controller';

@Module({
  imports: [forwardRef(() => TasksModule)],
  providers: [WorkersService, WorkersGateway],
  controllers: [WorkersController],
  exports: [WorkersService, WorkersGateway],
})
export class WorkersModule {}
