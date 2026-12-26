import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './core/prisma/prisma.service';
import { LEGACY_ASR_MODELS } from './modules/tasks/models/asr-models';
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

  describe('getInfo', () => {
    it('returns public server info with limits, live cluster capabilities, endpoints, and no secrets', async () => {
      const prevEnv = {
        JWT_SECRET: process.env.JWT_SECRET,
        NODE_TOKEN: process.env.NODE_TOKEN,
        ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
        DATABASE_URL: process.env.DATABASE_URL,
      };
      process.env.JWT_SECRET = 'super_secret_jwt_value_should_not_leak';
      process.env.NODE_TOKEN = 'super_secret_node_token_should_not_leak';
      process.env.ADMIN_PASSWORD = 'super_secret_admin_password_no_leak';
      process.env.DATABASE_URL = 'postgresql://user:secret_db_pass@db:5432/gv';

      try {
        const info = await appController.getInfo();

        expect(info.service).toEqual({
          name: 'Giga-Vox',
          version: '2.0.0',
          engine: 'GigaAM v4 (ONNX INT8 / CPU)',
          runtime: 'NestJS 12 + Go 1.26 CPU Workers',
        });

        expect(info.auth.scheme).toBe('Bearer');
        expect(info.auth.header).toBe('Authorization: Bearer <API_TOKEN>');
        expect(info.auth.queryTokenAllowed).toBe(false);

        expect(info.limits).toEqual({
          rateLimitMaxRequests: 120,
          rateLimitWindowSeconds: 60,
          maxFileSizeMb: 200,
          maxAudioDurationSeconds: 7200,
          taskLeaseTimeoutSeconds: 1800,
          maxTaskAttempts: 3,
          uploadRetentionHours: 24,
          supportedAudioFormats: [
            'aac',
            'amr',
            'flac',
            'm4a',
            'mp3',
            'mp4',
            'oga',
            'ogg',
            'opus',
            'wav',
            'webm',
            'wma',
          ],
        });

        expect(info.queue).toEqual({
          mode: 'fifo',
          storage: 'postgresql',
          autoRetryOnWorkerFailure: true,
          maxAttempts: 3,
          diarizationUnavailableBehavior:
            'fail-fast (400 DIARIZATION_DISABLED / 503 DIARIZATION_UNAVAILABLE)',
        });

        expect(info.cluster).toEqual({
          onlineWorkers: 1,
          totalSlots: 1,
          availableSlots: 1,
          models: ['v4_rnnt'],
          defaultModel: 'v4_rnnt',
          diarizationFeatureEnabled: false,
          diarizationAvailable: false,
          diarizationReason: 'disabled_by_feature_flag',
          legacyModelAliases: [...LEGACY_ASR_MODELS],
          punctuationModes: ['basic', 'e2e', 'pro', 'none'],
        });

        expect(info.endpoints).toEqual({
          openapiJson: '/api/docs-json',
          openapiYaml: '/api/docs-yaml',
          swaggerUi: '/api/docs',
          health: '/api/health',
          info: '/api/v1/info',
          submit: '/api/v1/transcription/submit',
          transcribeFile: '/api/v1/transcription/transcribe/file',
          transcribeUrl: '/api/v1/transcription/transcribe/url',
          taskStatus: '/api/v1/transcription/task/{taskId}',
          taskRetry: '/api/v1/transcription/task/{taskId}/retry',
          eventsStream: '/api/v1/transcription/events',
          taskEventsStream: '/api/v1/transcription/task/{taskId}/events',
        });

        expect(info.integrationNotes.length).toBeGreaterThanOrEqual(5);

        const serialized = JSON.stringify(info);
        expect(serialized).not.toContain(
          'super_secret_jwt_value_should_not_leak',
        );
        expect(serialized).not.toContain(
          'super_secret_node_token_should_not_leak',
        );
        expect(serialized).not.toContain('super_secret_admin_password_no_leak');
        expect(serialized).not.toContain('secret_db_pass');
      } finally {
        for (const [key, value] of Object.entries(prevEnv)) {
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      }
    });
  });
});
