import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { AuthenticatedRequest } from '../auth/models/authenticated-request.interface';
import { TasksService } from './services/tasks.service';
import { TasksController } from './tasks.controller';

describe('TasksController', () => {
  let controller: TasksController;
  let tasksServiceMock: { create: jest.Mock };

  beforeEach(async () => {
    tasksServiceMock = {
      create: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [{ provide: TasksService, useValue: tasksServiceMock }],
    }).compile();

    controller = module.get<TasksController>(TasksController);
  });

  it('rejects transcribeFileDirect when file is missing', async () => {
    const req = { user: { tokenId: 'tok-1' } } as AuthenticatedRequest;
    await expect(
      controller.transcribeFileDirect(
        undefined as unknown as Express.Multer.File,
        { model: 'v4_rnnt' },
        req,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(tasksServiceMock.create).not.toHaveBeenCalled();
  });
});
