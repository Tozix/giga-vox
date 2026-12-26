import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MulterModule } from '@nestjs/platform-express';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { MULTER_MODULE_OPTIONS } from '@nestjs/platform-express/multer/files.constants';
import { Test, TestingModule } from '@nestjs/testing';
import { GlobalRole } from '../../common/models/global-role.enum';
import { ROLES_KEY } from '../../core/decorators/roles.decorator';
import type { AuthenticatedRequest } from '../auth/models/authenticated-request.interface';
import { TasksService } from './services/tasks.service';
import { TasksController } from './tasks.controller';
import {
  audioFileFilter,
  createAudioUploadOptions,
} from './utils/audio-upload';

describe('TasksController', () => {
  let controller: TasksController;
  let tasksServiceMock: {
    create: jest.Mock;
    retryTask: jest.Mock;
    getStatistics: jest.Mock;
  };

  beforeEach(async () => {
    tasksServiceMock = {
      create: jest.fn(),
      retryTask: jest.fn(),
      getStatistics: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: EventEmitter2, useValue: new EventEmitter2() },
      ],
    }).compile();

    controller = module.get<TasksController>(TasksController);
  });

  it('rejects transcribeFileDirect when file is missing', async () => {
    const req = {
      user: { tokenId: 'tok-1', username: 'client', type: 'api' },
    } as AuthenticatedRequest;
    await expect(
      controller.transcribeFileDirect(undefined, { model: 'v4_rnnt' }, req),
    ).rejects.toThrow(BadRequestException);
    expect(tasksServiceMock.create).not.toHaveBeenCalled();
  });

  it('delegates retryTask with caller tokenId', async () => {
    const req = {
      user: { tokenId: 'tok-1', username: 'client', type: 'api' },
    } as AuthenticatedRequest;
    tasksServiceMock.retryTask.mockResolvedValue({
      taskId: 'task-1',
      status: 'PENDING',
    });

    const result = await controller.retryTask('task-1', req);

    expect(tasksServiceMock.retryTask).toHaveBeenCalledWith('task-1', 'tok-1');
    expect(result.taskId).toBe('task-1');
  });

  it('scopes getStats to caller tokenId for API tokens and null for admin', async () => {
    tasksServiceMock.getStatistics.mockResolvedValue({
      total: 3,
      completed: 2,
      failed: 0,
      pending: 1,
      processing: 0,
    });

    const apiReq = {
      user: { tokenId: 'tok-1', username: 'client', type: 'api' },
    } as AuthenticatedRequest;
    await controller.getStats(apiReq);
    expect(tasksServiceMock.getStatistics).toHaveBeenCalledWith('tok-1');

    const adminReq = {
      user: { tokenId: null, username: 'admin', type: 'admin' },
    } as AuthenticatedRequest;
    await controller.getStats(adminReq);
    expect(tasksServiceMock.getStatistics).toHaveBeenCalledWith(null);
  });

  it('protects GET /monitoring with GlobalRole.ADMIN', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      TasksController.prototype.getMonitoringSummary,
    ) as GlobalRole[] | undefined;
    expect(roles).toEqual([GlobalRole.ADMIN]);
  });

  it('resolves Multer upload limits dynamically after env is populated via MulterModule.registerAsync', async () => {
    const prevMaxMb = process.env.MAX_AUDIO_UPLOAD_MB;
    process.env.MAX_AUDIO_UPLOAD_MB = '350';

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          MulterModule.registerAsync({
            useFactory: () => createAudioUploadOptions(),
          }),
        ],
      }).compile();

      const multerOptions = moduleRef.get<MulterOptions>(MULTER_MODULE_OPTIONS);
      expect(multerOptions.limits?.fileSize).toBe(350 * 1024 * 1024);
      expect(multerOptions.fileFilter).toBe(audioFileFilter);
      expect(multerOptions.storage).toBeDefined();
    } finally {
      if (prevMaxMb === undefined) {
        delete process.env.MAX_AUDIO_UPLOAD_MB;
      } else {
        process.env.MAX_AUDIO_UPLOAD_MB = prevMaxMb;
      }
    }
  });
});
