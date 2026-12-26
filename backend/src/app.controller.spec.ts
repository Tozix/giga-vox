import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './core/prisma/prisma.service';
import { WorkersService } from './modules/workers/services/workers.service';

describe('AppController', () => {
  let appController: AppController;
  let prismaMock: { $queryRaw: jest.Mock };
  let workersServiceMock: {
    getOnlineNodes: jest.Mock;
    getClusterCapabilities: jest.Mock;
    isDiarizationFeatureEnabled: jest.Mock;
  };

  beforeEach(async () => {
    prismaMock = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };
    workersServiceMock = {
      getOnlineNodes: jest.fn().mockResolvedValue([{ nodeId: 'worker-1' }]),
      getClusterCapabilities: jest.fn().mockResolvedValue({
        onlineWorkers: 1,
        totalSlots: 1,
        availableSlots: 1,
        diarizationAvailable: false,
        diarizationFeatureEnabled: false,
        diarizationReason: 'disabled_by_feature_flag',
        models: ['v4_rnnt'],
        defaultModel: 'v4_rnnt',
      }),
      isDiarizationFeatureEnabled: jest.fn().mockReturnValue(false),
    };

    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: WorkersService, useValue: workersServiceMock },
        { provide: PrismaService, useValue: prismaMock },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('getHealth', () => {
    it('returns healthy 200 payload with legacy and new fields when DB is up', async () => {
      const res = { status: jest.fn() } as unknown as Response;
      const health = await appController.getHealth(res);

      expect(health).toEqual({
        status: 'healthy',
        scheduler_running: true,
        online_slaves: 1,
        slave_ids: ['worker-1'],
        db: 'up',
        onlineWorkers: 1,
        diarizationAvailable: false,
        diarizationFeatureEnabled: false,
      });
      expect(res.status).not.toHaveBeenCalled();
    });

    it('sets 503 and returns db: down when DB ping fails', async () => {
      prismaMock.$queryRaw.mockRejectedValueOnce(
        new Error('connection refused'),
      );
      const res = { status: jest.fn() } as unknown as Response;

      const health = await appController.getHealth(res);

      expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
      expect(health).toEqual({
        status: 'degraded',
        scheduler_running: true,
        online_slaves: 0,
        slave_ids: [],
        db: 'down',
        onlineWorkers: 0,
        diarizationAvailable: false,
        diarizationFeatureEnabled: false,
      });
    });
  });
});
