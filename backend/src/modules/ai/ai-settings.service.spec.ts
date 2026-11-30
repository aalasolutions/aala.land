import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SubscriptionTier } from '../companies/entities/company.entity';
import { Role } from '@shared/enums/roles.enum';
import { ROLES_KEY } from '@shared/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '@shared/guards/roles.guard';
import { AiSettingsService } from './ai-settings.service';
import { AiProviderController } from './ai-provider.controller';

const stored = (overrides: Record<string, unknown> = {}) => ({
  id: 'settings-1',
  companyId: 'company-1',
  byokEnabled: true,
  provider: 'openai',
  model: 'gpt-test',
  keyCiphertext: 'v1.stored',
  keyLast4: 'wxyz',
  status: 'valid',
  checkedAt: new Date('2026-11-28T10:00:00.000Z'),
  ...overrides,
});

const toolReply = {
  ok: true,
  json: async () => ({
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'confirm_connection', arguments: '{}' },
            },
          ],
        },
      },
    ],
  }),
};

const badRequest = {
  ok: false,
  status: 400,
  statusText: 'Bad Request',
  headers: { get: () => null },
  text: async () => '{}',
};

const build = (
  row: Record<string, unknown> | null = stored(),
  tier: SubscriptionTier = SubscriptionTier.PRO,
) => {
  let current = row;
  const settingsRepo = {
    findOne: jest.fn(async () => current),
    upsert: jest.fn(async (values: Record<string, unknown>) => {
      current = { ...(current ?? {}), ...values, id: 'settings-1' };
    }),
    update: jest.fn(
      async (_where: unknown, values: Record<string, unknown>) => {
        if (current) current = { ...current, ...values };
      },
    ),
  };
  const companyRepo = {
    findOne: jest
      .fn()
      .mockResolvedValue({ id: 'company-1', subscriptionTier: tier }),
  };
  const encryption = {
    encrypt: jest.fn().mockReturnValue('v1.new'),
    decrypt: jest.fn().mockReturnValue('sk-stored-key'),
  };
  const ai = { clearCache: jest.fn() };
  const service = new AiSettingsService(
    settingsRepo as any,
    companyRepo as any,
    encryption as any,
    ai as any,
  );
  return { service, settingsRepo, companyRepo, encryption, ai };
};

describe('AiSettingsService', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('get', () => {
    it('never returns the key or its ciphertext', async () => {
      const { service } = build();
      const view = await service.get('company-1');
      expect(view).toEqual({
        enabled: true,
        provider: 'openai',
        model: 'gpt-test',
        keyLast4: 'wxyz',
        status: 'valid',
        checkedAt: '2026-11-28T10:00:00.000Z',
      });
      expect(JSON.stringify(view)).not.toContain('v1.stored');
    });

    it('shows a stored key to a Free company so it can be removed', async () => {
      const { service, companyRepo } = build(stored(), SubscriptionTier.FREE);
      expect((await service.get('company-1')).keyLast4).toBe('wxyz');
      expect(companyRepo.findOne).not.toHaveBeenCalled();
    });

    it('reads only the caller company row', async () => {
      const { service, settingsRepo } = build(null);
      expect(await service.get('company-2')).toEqual({
        enabled: false,
        provider: null,
        model: null,
        keyLast4: null,
        status: null,
        checkedAt: null,
      });
      expect(settingsRepo.findOne).toHaveBeenCalledWith({
        where: { companyId: 'company-2' },
      });
    });
  });

  describe('save', () => {
    it('checks the typed key, then stores it encrypted, valid and on', async () => {
      const { service, settingsRepo, encryption, ai } = build(null);
      global.fetch = jest.fn().mockResolvedValue(toolReply) as any;

      const view = await service.save('company-1', {
        provider: 'openai',
        model: 'gpt-test',
        apiKey: ' sk-new-key-1234 ',
      });

      expect(encryption.encrypt).toHaveBeenCalledWith(
        'sk-new-key-1234',
        'AI_KEY_ENC_KEY',
      );
      expect(
        (global.fetch as jest.Mock).mock.calls[0][1].headers.Authorization,
      ).toBe('Bearer sk-new-key-1234');
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: 'company-1',
          byokEnabled: true,
          provider: 'openai',
          model: 'gpt-test',
          keyCiphertext: 'v1.new',
          keyLast4: '1234',
          status: 'valid',
        }),
        ['companyId'],
      );
      expect(ai.clearCache).toHaveBeenCalledWith('company-1');
      expect(view.keyLast4).toBe('1234');
    });

    it('saves nothing when the check fails and says why', async () => {
      const { service, settingsRepo, ai } = build(null);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        headers: { get: () => null },
        text: async () => '{}',
      }) as any;

      await expect(
        service.save('company-1', {
          provider: 'openai',
          model: 'gpt-test',
          apiKey: 'sk-bad-key-0000',
        }),
      ).rejects.toThrow(
        new BadRequestException('The key was rejected by the provider'),
      );
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
      expect(ai.clearCache).not.toHaveBeenCalled();
    });

    it('refuses a check the provider rejects with the rejected message', async () => {
      const { service, settingsRepo } = build(null);
      global.fetch = jest.fn().mockResolvedValue(badRequest) as any;
      await expect(
        service.save('company-1', {
          provider: 'openai',
          model: 'gpt-test',
          apiKey: 'sk-new-key-1234',
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'The provider rejected the request for this model',
        ),
      );
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
    });

    it('reuses the stored key for a model change on the same provider', async () => {
      const { service, settingsRepo, encryption } = build();
      global.fetch = jest.fn().mockResolvedValue(toolReply) as any;

      await service.save('company-1', {
        provider: 'openai',
        model: 'gpt-other',
      });

      expect(encryption.decrypt).toHaveBeenCalledWith(
        'v1.stored',
        'AI_KEY_ENC_KEY',
      );
      expect(encryption.encrypt).not.toHaveBeenCalled();
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-other',
          keyCiphertext: 'v1.stored',
          keyLast4: 'wxyz',
        }),
        ['companyId'],
      );
    });

    it.each([
      ['a first save', null],
      ['a provider change', stored({ provider: 'anthropic' })],
    ])('requires the key on %s', async (_label, row) => {
      const { service } = build(row);
      global.fetch = jest.fn() as any;
      await expect(
        service.save('company-1', { provider: 'openai', model: 'gpt-test' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('strips the models/ prefix from a Gemini id', async () => {
      const { service, settingsRepo } = build(null);
      global.fetch = jest.fn().mockResolvedValue(toolReply) as any;
      await service.save('company-1', {
        provider: 'gemini',
        model: 'models/gemini-pro',
        apiKey: 'gemini-key-5678',
      });
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gemini-pro' }),
        ['companyId'],
      );
    });

    it('refuses a Free company', async () => {
      const { service } = build(null, SubscriptionTier.FREE);
      await expect(
        service.save('company-1', {
          provider: 'openai',
          model: 'gpt-test',
          apiKey: 'sk-new-key-1234',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses to save when the encryption key is unusable', async () => {
      const { service, encryption, settingsRepo } = build(null);
      encryption.encrypt.mockImplementation(() => {
        throw new Error('AI_KEY_ENC_KEY is missing');
      });
      await expect(
        service.save('company-1', {
          provider: 'openai',
          model: 'gpt-test',
          apiKey: 'sk-new-key-1234',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
    });
  });

  describe('listModels', () => {
    it('maps a provider failure to the fixed message', async () => {
      const { service } = build(null);
      global.fetch = jest.fn().mockRejectedValue(new Error('down')) as any;
      await expect(
        service.listModels('company-1', {
          provider: 'openai',
          apiKey: 'sk-new-key-1234',
        }),
      ).rejects.toThrow(
        new BadRequestException('Could not reach the provider, try again'),
      );
    });

    it('uses the stored key when none is typed', async () => {
      const { service } = build();
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-test' }] }),
      }) as any;
      expect(
        await service.listModels('company-1', { provider: 'openai' }),
      ).toEqual([
        {
          id: 'gpt-test',
          name: 'gpt-test',
          maxInputTokens: null,
          maxOutputTokens: null,
        },
      ]);
      expect(
        (global.fetch as jest.Mock).mock.calls[0][1].headers.Authorization,
      ).toBe('Bearer sk-stored-key');
    });

    it('sorts models by name, case-insensitive, ties by id', async () => {
      const { service } = build(null);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'model-c', display_name: 'beta' },
            { id: 'model-b', display_name: 'Alpha' },
            { id: 'model-a', display_name: 'alpha' },
          ],
          has_more: false,
        }),
      }) as any;
      const models = await service.listModels('company-1', {
        provider: 'anthropic',
        apiKey: 'sk-ant-new-key-1234',
      });
      expect(models.map((model) => model.id)).toEqual([
        'model-a',
        'model-b',
        'model-c',
      ]);
    });

    it('refuses a Free company', async () => {
      const { service } = build(null, SubscriptionTier.FREE);
      await expect(
        service.listModels('company-1', {
          provider: 'openai',
          apiKey: 'sk-12345678',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('toggle and remove', () => {
    it('turns the key off on any plan and keeps it', async () => {
      const { service, settingsRepo, ai } = build(
        stored(),
        SubscriptionTier.FREE,
      );
      const view = await service.toggle('company-1', false);
      expect(settingsRepo.update).toHaveBeenCalledWith(
        { id: 'settings-1', companyId: 'company-1' },
        { byokEnabled: false },
      );
      expect(view.enabled).toBe(false);
      expect(view.keyLast4).toBe('wxyz');
      expect(ai.clearCache).toHaveBeenCalledWith('company-1');
    });

    it('turns on only on a paid plan with a stored key', async () => {
      await expect(
        build(stored(), SubscriptionTier.FREE).service.toggle(
          'company-1',
          true,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        build(null).service.toggle('company-1', true),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(
        (
          await build(stored({ byokEnabled: false })).service.toggle(
            'company-1',
            true,
          )
        ).enabled,
      ).toBe(true);
    });

    it('clears the key, scoped to the caller company, and turns it off', async () => {
      const { service, settingsRepo, ai } = build(
        stored(),
        SubscriptionTier.FREE,
      );
      const view = await service.remove('company-1');
      expect(settingsRepo.update).toHaveBeenCalledWith(
        { companyId: 'company-1' },
        expect.objectContaining({
          byokEnabled: false,
          provider: null,
          keyCiphertext: null,
          keyLast4: null,
          status: null,
        }),
      );
      expect(view).toEqual(
        expect.objectContaining({ enabled: false, keyLast4: null }),
      );
      expect(ai.clearCache).toHaveBeenCalledWith('company-1');
    });
  });
});

describe('AiProviderController', () => {
  it('needs a signed-in company admin for every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AiProviderController)).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AiProviderController)).toEqual([
      Role.COMPANY_ADMIN,
    ]);
  });

  it('always acts on the company in the token', async () => {
    const settings = {
      get: jest.fn(),
      listModels: jest.fn(),
      save: jest.fn(),
      toggle: jest.fn(),
      remove: jest.fn(),
    };
    const controller = new AiProviderController(settings as any);
    const req = {
      user: { userId: 'u1', companyId: 'company-1', role: Role.COMPANY_ADMIN },
    } as any;
    await controller.get(req);
    await controller.listModels(req, { provider: 'openai' });
    await controller.save(req, { provider: 'openai', model: 'm' });
    await controller.toggle(req, { enabled: true });
    await controller.remove(req);
    for (const fn of Object.values(settings)) {
      expect(fn.mock.calls[0][0]).toBe('company-1');
    }
  });

  it('refuses a token without a company', () => {
    const controller = new AiProviderController({ get: jest.fn() } as any);
    expect(() =>
      controller.get({
        user: { userId: 'u1', role: Role.COMPANY_ADMIN },
      } as any),
    ).toThrow(ForbiddenException);
  });
});
