import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import { InternalController } from './internal.controller';
import { TasksService } from './services/tasks.service';

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    existsSync: jest.fn(),
    createReadStream: jest.fn(),
  };
});

describe('InternalController', () => {
  let controller: InternalController;
  let tasksServiceMock: { findByTaskId: jest.Mock };

  beforeEach(async () => {
    tasksServiceMock = { findByTaskId: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'NODE_TOKEN') return 'valid-secret-node-token';
              if (key === 'UPLOAD_DIR') return './uploads';
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    controller = module.get<InternalController>(InternalController);
  });

  it('rejects request without Authorization Bearer header (401)', async () => {
    await expect(
      controller.downloadFile('task-1', undefined, {} as Response),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects request with wrong Bearer token (403)', async () => {
    await expect(
      controller.downloadFile('task-1', 'Bearer wrong-token', {} as Response),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks path traversal outside UPLOAD_DIR (403)', async () => {
    tasksServiceMock.findByTaskId.mockResolvedValueOnce({
      taskId: 'task-evil',
      filePath: '../../etc/passwd',
      status: 'PROCESSING',
    });

    await expect(
      controller.downloadFile(
        'task-evil',
        'Bearer valid-secret-node-token',
        {} as Response,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns 404 when task does not exist', async () => {
    tasksServiceMock.findByTaskId.mockResolvedValueOnce(null);

    await expect(
      controller.downloadFile(
        'missing-task',
        'Bearer valid-secret-node-token',
        {} as Response,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('handles ReadStream error safely without unhandled error event', async () => {
    tasksServiceMock.findByTaskId.mockResolvedValueOnce({
      taskId: 'task-race',
      filePath: './uploads/deleted-mid-flight.mp3',
      status: 'PROCESSING',
    });

    (fs.existsSync as jest.Mock).mockReturnValueOnce(true);
    const mockStream = Object.assign(new EventEmitter(), {
      pipe: jest.fn(),
      destroy: jest.fn(),
      destroyed: false,
    });
    (fs.createReadStream as jest.Mock).mockReturnValueOnce(mockStream);

    const jsonMock = jest.fn();
    const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      set: jest.fn(),
      status: statusMock,
      destroy: jest.fn(),
    });

    await controller.downloadFile(
      'task-race',
      'Bearer valid-secret-node-token',
      mockRes as unknown as Response,
    );

    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    mockStream.emit('error', enoent);

    expect(statusMock).toHaveBeenCalledWith(404);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 }),
    );
  });
});
