import { SubscriptionTier } from '../companies/entities/company.entity';
import { Role } from '@shared/enums/roles.enum';
import { AiService } from './ai.service';
import type { AiCallTrace, AiProvider } from './ai-provider';
import { AI_KEY_TAB_LABEL, failureAlert } from './ai.constants';

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'settings-1',
  companyId: 'company-1',
  byokEnabled: true,
  provider: 'anthropic',
  model: 'claude-test',
  keyCiphertext: 'v1.stored',
  keyLast4: 'abcd',
  status: 'valid',
  ...overrides,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

const build = (stored: Record<string, unknown> | null = row()) => {
  const settingsRepo = {
    findOne: jest.fn().mockResolvedValue(stored),
    query: jest.fn().mockResolvedValue([[{ id: 'settings-1' }], 1]),
  };
  const userRepo = {
    find: jest.fn().mockResolvedValue([
      {
        id: 'u1',
        email: 'one@example.com',
        name: 'Test One',
        role: Role.COMPANY_ADMIN,
      },
      {
        id: 'u2',
        email: 'two@example.com',
        name: 'Test Two',
        role: Role.ADMIN,
      },
    ]),
  };
  const encryption = { decrypt: jest.fn().mockReturnValue('sk-company-key') };
  const notifications = { create: jest.fn().mockResolvedValue({}) };
  const email = { sendAiKeyFailed: jest.fn().mockResolvedValue(undefined) };
  const service = new AiService(
    settingsRepo as any,
    userRepo as any,
    encryption as any,
    notifications as any,
    email as any,
  );
  return { service, settingsRepo, userRepo, encryption, notifications, email };
};

describe('AiService resolution', () => {
  beforeEach(() => {
    process.env.AI_API_KEY = 'hosted-key';
    process.env.AI_BASE_URL = 'http://hosted';
    process.env.AI_MODEL = 'hosted-model';
  });
  afterEach(() => {
    delete process.env.AI_API_KEY;
    delete process.env.AI_BASE_URL;
    delete process.env.AI_MODEL;
  });

  it.each([SubscriptionTier.PRO, SubscriptionTier.ENTERPRISE])(
    'runs %s on the company key',
    async (tier) => {
      const { service, encryption } = build();
      const provider = await service.resolve('company-1', tier);
      expect(provider.byok).toBe(true);
      expect(provider.kind).toBe('anthropic');
      expect(provider.model).toBe('claude-test');
      expect(provider.companyId).toBe('company-1');
      expect(provider.keyCiphertext).toBe('v1.stored');
      expect(provider.isConfigured()).toBe(true);
      expect(encryption.decrypt).toHaveBeenCalledWith(
        'v1.stored',
        'AI_KEY_ENC_KEY',
      );
    },
  );

  it.each([
    ['a Free company with a stored key', SubscriptionTier.FREE, row()],
    ['an unknown tier', undefined, row()],
    ['a paid company with no row', SubscriptionTier.PRO, null],
    [
      'a paid company with the key turned off',
      SubscriptionTier.PRO,
      row({ byokEnabled: false }),
    ],
  ])('uses the hosted model for %s', async (_label, tier, stored) => {
    const { service, settingsRepo } = build(stored);
    const provider = await service.resolve('company-1', tier);
    expect(provider.byok).toBe(false);
    expect(provider.kind).toBe('hosted');
    expect(provider.isConfigured()).toBe(true);
    if (tier === SubscriptionTier.FREE) {
      expect(settingsRepo.findOne).not.toHaveBeenCalled();
    }
  });

  it('keeps a key with exhausted quota in use so turns retry it', async () => {
    const { service, encryption } = build(row({ status: 'quota_exhausted' }));
    const provider = await service.resolve('company-1', SubscriptionTier.PRO);
    expect(provider.byok).toBe(true);
    expect(provider.isConfigured()).toBe(true);
    expect(encryption.decrypt).toHaveBeenCalledWith(
      'v1.stored',
      'AI_KEY_ENC_KEY',
    );
  });

  it.each(['invalid_key', 'model_unavailable', null])(
    'gives an unconfigured BYOK provider, never the hosted one, for status %s',
    async (status) => {
      const { service, encryption } = build(row({ status }));
      const provider = await service.resolve('company-1', SubscriptionTier.PRO);
      expect(provider.byok).toBe(true);
      expect(provider.isConfigured()).toBe(false);
      expect(encryption.decrypt).not.toHaveBeenCalled();
    },
  );

  it('gives an unconfigured BYOK provider when the key does not decrypt', async () => {
    const { service, encryption } = build();
    encryption.decrypt.mockReturnValue(null);
    const provider = await service.resolve('company-1', SubscriptionTier.PRO);
    expect(provider.byok).toBe(true);
    expect(provider.isConfigured()).toBe(false);
  });

  it('caches the row per company and reloads it after clearCache', async () => {
    const { service, settingsRepo } = build();
    await service.resolve('company-1', SubscriptionTier.PRO);
    await service.resolve('company-1', SubscriptionTier.PRO);
    await service.resolve('company-2', SubscriptionTier.PRO);
    expect(settingsRepo.findOne).toHaveBeenCalledTimes(2);
    expect(settingsRepo.findOne).toHaveBeenCalledWith({
      where: { companyId: 'company-1' },
    });
    expect(settingsRepo.findOne).toHaveBeenCalledWith({
      where: { companyId: 'company-2' },
    });
    service.clearCache('company-1');
    await service.resolve('company-1', SubscriptionTier.PRO);
    expect(settingsRepo.findOne).toHaveBeenCalledTimes(3);
  });
});

describe('AiService key failures', () => {
  const INVALID_KEY_ALERT = `Anthropic rejected your AI key. AI replies are paused until a working key is saved in the ${AI_KEY_TAB_LABEL} tab on the Company page.`;
  const INVALID_KEY_ADMIN_ALERT = `Anthropic rejected your AI key. AI replies are paused until a company admin saves a working key in the ${AI_KEY_TAB_LABEL} tab on the Company page.`;

  const failing = (byok = true): AiProvider =>
    ({
      byok,
      kind: 'anthropic',
      companyId: 'company-1',
      keyCiphertext: 'v1.stored',
      model: 'claude-test',
      complete: jest.fn(async (_r: unknown, trace: AiCallTrace) => {
        trace.failure = 'invalid_key';
        return null;
      }),
    }) as unknown as AiProvider;

  const call = (service: AiService, provider: AiProvider) =>
    service.complete(
      provider,
      { messages: [], tools: [], allowTools: false, nudged: false },
      { attempts: 0, result: 'not_configured' },
      Date.now() + 1000,
    );

  it('claims the status against the key that failed and alerts each admin once', async () => {
    const { service, settingsRepo, userRepo, notifications, email } = build();

    await call(service, failing());
    await flush();

    expect(settingsRepo.query).toHaveBeenCalledWith(
      expect.stringContaining(
        `WHERE "company_id" = $1 AND "key_ciphertext" = $2 AND "model" = $4
            AND "status" = ANY($5) AND "status" <> $3`,
      ),
      [
        'company-1',
        'v1.stored',
        'invalid_key',
        'claude-test',
        ['valid', 'quota_exhausted'],
      ],
    );
    expect(userRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyId: 'company-1' }),
      }),
    );
    const roles = userRepo.find.mock.calls[0][0].where.role;
    expect(roles.value).toEqual([Role.ADMIN, Role.COMPANY_ADMIN]);
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledWith(
      'company-1',
      expect.objectContaining({ userId: 'u1', type: 'AI_KEY_FAILED' }),
    );
    expect(email.sendAiKeyFailed).toHaveBeenCalledWith(
      { email: 'one@example.com', name: 'Test One' },
      INVALID_KEY_ALERT,
      true,
    );
    expect(email.sendAiKeyFailed).toHaveBeenCalledWith(
      { email: 'two@example.com', name: 'Test Two' },
      INVALID_KEY_ADMIN_ALERT,
      false,
    );
    expect(notifications.create).toHaveBeenCalledWith(
      'company-1',
      expect.objectContaining({ userId: 'u1', message: INVALID_KEY_ALERT }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      'company-1',
      expect.objectContaining({
        userId: 'u2',
        message: INVALID_KEY_ADMIN_ALERT,
      }),
    );
    expect(email.sendAiKeyFailed).toHaveBeenCalledTimes(2);
  });

  it('sends one alert when parallel turns fail on the same key', async () => {
    const { service, settingsRepo, notifications } = build();
    settingsRepo.query
      .mockResolvedValueOnce([[{ id: 'settings-1' }], 1])
      .mockResolvedValue([[], 0]);

    await Promise.all([
      call(service, failing()),
      call(service, failing()),
      call(service, failing()),
    ]);
    await flush();

    expect(settingsRepo.query).toHaveBeenCalledTimes(3);
    expect(notifications.create).toHaveBeenCalledTimes(2);
  });

  it('never marks a newer key when the claim finds no matching row', async () => {
    const { service, settingsRepo, notifications, email } = build();
    settingsRepo.query.mockResolvedValue([[], 0]);
    expect(
      await service.markFailed(
        {
          kind: 'anthropic',
          companyId: 'company-1',
          keyCiphertext: 'v1.old',
          model: 'claude-test',
        },
        'invalid_key',
      ),
    ).toBe(false);
    expect(notifications.create).not.toHaveBeenCalled();
    expect(email.sendAiKeyFailed).not.toHaveBeenCalled();
  });

  it('never marks a newly saved model when a turn on the old model fails', async () => {
    const { service, settingsRepo, notifications, email } = build();
    settingsRepo.query.mockResolvedValue([[], 0]);
    expect(
      await service.markFailed(
        {
          kind: 'anthropic',
          companyId: 'company-1',
          keyCiphertext: 'v1.stored',
          model: 'claude-old',
        },
        'model_unavailable',
      ),
    ).toBe(false);
    expect(settingsRepo.query).toHaveBeenCalledWith(
      expect.stringContaining(`AND "model" = $4`),
      [
        'company-1',
        'v1.stored',
        'model_unavailable',
        'claude-old',
        ['valid', 'quota_exhausted'],
      ],
    );
    expect(notifications.create).not.toHaveBeenCalled();
    expect(email.sendAiKeyFailed).not.toHaveBeenCalled();
  });

  it('names the provider when the chosen model is gone', () => {
    expect(failureAlert('model_unavailable', 'Google Gemini', true)).toBe(
      `The chosen model is no longer available on your Google Gemini account. AI replies are paused until a working key is saved in the ${AI_KEY_TAB_LABEL} tab on the Company page.`,
    );
  });

  it('gives both roles the same quota outcome', () => {
    const expected =
      'Your OpenAI account, the one your AI key belongs to, has run out of quota. AI replies resume on their own once that account has quota again.';
    expect(failureAlert('quota_exhausted', 'OpenAI', true)).toBe(expected);
    expect(failureAlert('quota_exhausted', 'OpenAI', false)).toBe(expected);
  });

  it('never claims for the hosted model', async () => {
    const { service, settingsRepo } = build();
    await call(service, failing(false));
    expect(settingsRepo.query).not.toHaveBeenCalled();
  });

  it('returns from the turn without waiting for the alerts', async () => {
    const { service, userRepo, notifications } = build();
    userRepo.find.mockReturnValue(new Promise(() => undefined));
    await expect(call(service, failing())).resolves.toBeNull();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('keeps alerting the other admins when one notification fails', async () => {
    const { service, notifications, email } = build();
    notifications.create.mockRejectedValueOnce(new Error('socket down'));
    await call(service, failing());
    await flush();
    expect(email.sendAiKeyFailed).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledTimes(2);
  });
});

describe('AiService quota recovery', () => {
  const provider = (succeed: boolean): AiProvider =>
    ({
      byok: true,
      kind: 'anthropic',
      companyId: 'company-1',
      keyCiphertext: 'v1.stored',
      model: 'claude-test',
      complete: jest.fn(async (_r: unknown, trace: AiCallTrace) => {
        if (succeed) return { choices: [] };
        trace.failure = 'quota_exhausted';
        return null;
      }),
    }) as unknown as AiProvider;

  const call = (service: AiService, p: AiProvider) =>
    service.complete(
      p,
      { messages: [], tools: [], allowTools: false, nudged: false },
      { attempts: 0, result: 'not_configured' },
      Date.now() + 1000,
    );

  it('claims quota exhaustion once and alerts, keeping the key usable', async () => {
    const { service, settingsRepo, notifications } = build();
    await call(service, provider(false));
    await flush();
    expect(settingsRepo.query).toHaveBeenCalledWith(
      expect.stringContaining('"status" = ANY($5)'),
      [
        'company-1',
        'v1.stored',
        'quota_exhausted',
        'claude-test',
        ['valid', 'quota_exhausted'],
      ],
    );
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledWith(
      'company-1',
      expect.objectContaining({
        message:
          'Your Anthropic account, the one your AI key belongs to, has run out of quota. AI replies resume on their own once that account has quota again.',
      }),
    );
  });

  it('keeps a successful reply when the settings read fails', async () => {
    const { service, settingsRepo } = build();
    settingsRepo.findOne.mockRejectedValue(new Error('db down'));
    await expect(call(service, provider(true))).resolves.toEqual({
      choices: [],
    });
    expect(settingsRepo.query).not.toHaveBeenCalled();
  });

  it('restores valid on the first success after a quota failure, with no alert', async () => {
    const { service, settingsRepo, notifications, email } = build(
      row({ status: 'quota_exhausted' }),
    );
    await call(service, provider(true));
    expect(settingsRepo.query).toHaveBeenCalledTimes(1);
    const [sql, params] = settingsRepo.query.mock.calls[0];
    expect(sql).toContain(`SET "status" = 'valid'`);
    expect(sql).toContain(
      `WHERE "company_id" = $1 AND "status" = 'quota_exhausted'`,
    );
    expect(sql).toContain(`AND "key_ciphertext" = $2 AND "model" = $3`);
    expect(params).toEqual(['company-1', 'v1.stored', 'claude-test']);
    expect(notifications.create).not.toHaveBeenCalled();
    expect(email.sendAiKeyFailed).not.toHaveBeenCalled();
  });

  it('runs no update on a success while the key is already valid', async () => {
    const { service, settingsRepo } = build();
    await call(service, provider(true));
    expect(settingsRepo.query).not.toHaveBeenCalled();
  });
});
