import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Role } from '@shared/enums/roles.enum';
import { ROLE_FORBIDDEN_MESSAGE } from '@shared/guards/roles.guard';
import { TIER_FEATURE_MESSAGE } from '@shared/utils/tier.util';
import {
  Company,
  SubscriptionTier,
} from '../companies/entities/company.entity';
import { EncryptionService } from '../encryption/encryption.service';
import { AiProviderController } from './ai-provider.controller';
import { AiSettingsService } from './ai-settings.service';
import { AiService } from './ai.service';
import { CompanyAiSettings } from './entities/company-ai-settings.entity';
import { createByokProvider } from './providers';

jest.mock('./providers', () => ({
  ...jest.requireActual('./providers'),
  createByokProvider: jest.fn(),
}));

const COMPANY_ID = '123e4567-e89b-12d3-a456-426614174001';

const storedRow = {
  id: 'settings-1',
  companyId: COMPANY_ID,
  byokEnabled: true,
  provider: 'openai',
  model: 'gpt-test',
  keyCiphertext: 'v1.stored-ciphertext',
  keyLast4: 'abcd',
  status: 'valid',
  checkedAt: new Date('2026-01-01T00:00:00Z'),
};

const SAVE_BODY = {
  provider: 'openai',
  model: 'gpt-test',
  apiKey: 'sk-test-key-1234',
};

describe('AiProviderController (http)', () => {
  let app: INestApplication;
  let user: { userId: string; companyId: string; role: Role; email: string };
  const settingsRepo = {
    findOne: jest.fn(),
    upsert: jest.fn(),
    update: jest.fn(),
  };
  const companyRepo = { findOne: jest.fn() };
  const encryption = {
    encrypt: jest.fn().mockReturnValue('v1.new-ciphertext'),
    decrypt: jest.fn().mockReturnValue('sk-stored-key'),
  };
  const ai = { clearCache: jest.fn() };
  const providerFactory = createByokProvider as jest.Mock;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [AiProviderController],
      providers: [
        AiSettingsService,
        {
          provide: getRepositoryToken(CompanyAiSettings),
          useValue: settingsRepo,
        },
        { provide: getRepositoryToken(Company), useValue: companyRepo },
        { provide: EncryptionService, useValue: encryption },
        { provide: AiService, useValue: ai },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context) => {
          context.switchToHttp().getRequest().user = user;
          return true;
        },
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = {
      userId: 'user-1',
      companyId: COMPANY_ID,
      role: Role.COMPANY_ADMIN,
      email: 'user@example.com',
    };
    settingsRepo.findOne.mockResolvedValue(storedRow);
    companyRepo.findOne.mockResolvedValue({
      id: COMPANY_ID,
      subscriptionTier: SubscriptionTier.PRO,
    });
  });

  const routes = [
    () => request(app.getHttpServer()).get('/ai/provider'),
    () =>
      request(app.getHttpServer())
        .post('/ai/provider/models')
        .send({ provider: 'openai' }),
    () => request(app.getHttpServer()).put('/ai/provider').send(SAVE_BODY),
    () =>
      request(app.getHttpServer())
        .post('/ai/provider/toggle')
        .send({ enabled: true }),
    () => request(app.getHttpServer()).delete('/ai/provider'),
  ];

  it.each([Role.ADMIN, Role.MANAGER, Role.AGENT, Role.ACCOUNTANT])(
    'rejects %s with 403 on every route',
    async (role) => {
      user.role = role;
      for (const route of routes) {
        const res = await route();
        expect(res.status).toBe(403);
        expect(res.body.message).toBe(ROLE_FORBIDDEN_MESSAGE);
      }
      expect(settingsRepo.findOne).not.toHaveBeenCalled();
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
      expect(settingsRepo.update).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'PUT',
      () => request(app.getHttpServer()).put('/ai/provider').send(SAVE_BODY),
    ],
    [
      'POST models',
      () =>
        request(app.getHttpServer())
          .post('/ai/provider/models')
          .send({ provider: 'openai' }),
    ],
  ])('rejects a FREE company with the tier message on %s', async (_, send) => {
    companyRepo.findOne.mockResolvedValue({
      id: COMPANY_ID,
      subscriptionTier: SubscriptionTier.FREE,
    });
    const res = await send();
    expect(res.status).toBe(403);
    expect(res.body.message).toBe(TIER_FEATURE_MESSAGE);
    expect(providerFactory).not.toHaveBeenCalled();
    expect(settingsRepo.upsert).not.toHaveBeenCalled();
  });

  it('returns the settings without the key or its ciphertext', async () => {
    const res = await request(app.getHttpServer()).get('/ai/provider');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: 'openai', keyLast4: 'abcd' });
    expect(res.body).not.toHaveProperty('keyCiphertext');
    expect(res.body).not.toHaveProperty('apiKey');
    expect(JSON.stringify(res.body)).not.toContain('v1.stored-ciphertext');
  });

  it('returns 400 and saves nothing when the provider rejects the key', async () => {
    providerFactory.mockReturnValue({
      check: jest.fn().mockResolvedValue('invalid_key'),
    });
    const res = await request(app.getHttpServer())
      .put('/ai/provider')
      .send(SAVE_BODY);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('The key was rejected by the provider');
    expect(settingsRepo.upsert).not.toHaveBeenCalled();
    expect(settingsRepo.update).not.toHaveBeenCalled();
    expect(ai.clearCache).not.toHaveBeenCalled();
  });
});
