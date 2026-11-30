import { Logger } from '@nestjs/common';
import type { AiCallTrace, CompletionRequest } from '../ai-provider';
import { buildHostedConfig } from '../ai-provider';
import { createByokProvider, HostedAiProvider } from '.';
import { CHECK_TOOL } from './base.provider';

const identity = {
  companyId: 'company-1',
  apiKey: 'sk-company-key',
  model: 'model-1',
  keyCiphertext: 'v1.stored',
};

const TOOL = {
  type: 'function',
  function: {
    name: 'search_properties',
    description: 'd',
    parameters: { type: 'object', properties: {}, required: [] },
  },
};

const request = (overrides: Partial<CompletionRequest> = {}) => ({
  messages: [
    { role: 'system' as const, content: 'S' },
    { role: 'user' as const, content: 'hi' },
  ],
  tools: [TOOL],
  allowTools: true,
  nudged: true,
  ...overrides,
});

const newTrace = (): AiCallTrace => ({ attempts: 0, result: 'not_configured' });

const ok = (json: unknown) => ({ ok: true, json: async () => json });

const failed = (status: number, body: string) => ({
  ok: false,
  status,
  statusText: 'Error',
  headers: { get: () => null },
  text: async () => body,
});

const geminiRateLimit = (retryDelay: string) =>
  JSON.stringify({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            { quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' },
          ],
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
      ],
    },
  });

const chatReply = (message: object) => ok({ choices: [{ message }] });

const sentBody = () =>
  JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);

describe('AI provider adapters', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.AI_EXTRA_BODY;
    jest.restoreAllMocks();
  });

  describe('request settings', () => {
    beforeEach(() => {
      process.env.AI_EXTRA_BODY = '{"top_k":20,"reasoning_effort":"low"}';
      global.fetch = jest
        .fn()
        .mockResolvedValue(chatReply({ content: 'x' })) as any;
    });

    it('sends OpenAI a fixed body with max_completion_tokens and nothing from the hosted env', async () => {
      await createByokProvider('openai', identity).complete(
        request(),
        newTrace(),
        Date.now() + 60000,
      );
      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer sk-company-key');
      expect(sentBody()).toEqual({
        model: 'model-1',
        messages: request().messages,
        stream: false,
        max_completion_tokens: 8192,
        tools: [TOOL],
      });
    });

    it('sends Gemini the same fixed body on its OpenAI endpoint with max_tokens', async () => {
      await createByokProvider('gemini', identity).complete(
        request({ allowTools: false }),
        newTrace(),
        Date.now() + 60000,
      );
      const [url] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      );
      expect(sentBody()).toEqual({
        model: 'model-1',
        messages: request().messages,
        stream: false,
        max_tokens: 8192,
        tools: [TOOL],
        tool_choice: 'none',
      });
    });

    it('sends Anthropic the native Messages API with its version header', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          ok({
            content: [{ type: 'text', text: 'Hi' }],
            stop_reason: 'end_turn',
          }),
        ) as any;
      const raw = await createByokProvider('anthropic', identity).complete(
        request(),
        newTrace(),
        Date.now() + 60000,
      );
      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(init.headers['x-api-key']).toBe('sk-company-key');
      expect(init.headers['anthropic-version']).toBe('2026-10-21');
      expect(init.headers).not.toHaveProperty('Authorization');
      const body = sentBody();
      expect(body.system).toBe('S');
      expect(body.max_tokens).toBe(8192);
      for (const key of [
        'temperature',
        'top_p',
        'top_k',
        'reasoning_effort',
        'thinking',
      ]) {
        expect(body).not.toHaveProperty(key);
      }
      expect(raw?.choices[0].message.content).toBe('Hi');
      expect(raw?.choices[0].finish_reason).toBe('stop');
    });

    it('gives the BYOK classifier a token floor a reasoning model can use', async () => {
      await createByokProvider('openai', identity).complete(
        request({ purpose: 'classifier', tools: [] }),
        newTrace(),
        Date.now() + 60000,
      );
      expect(sentBody().max_completion_tokens).toBe(2048);
    });

    it('keeps the hosted classifier limits and drops its reasoning switches', async () => {
      process.env.AI_CLASSIFIER_MAX_TOKENS = '96';
      const hosted = new HostedAiProvider(
        'company-1',
        buildHostedConfig({
          profile: undefined,
          host: 'http://hosted',
          apiKey: 'k',
          model: 'm',
          temperature: 0.7,
          topP: 0.9,
          maxTokens: 2048,
          maxTokensField: undefined,
          retryFrequencyPenalty: 0.5,
          extraBody: '{"top_k":20,"reasoning_effort":"low"}',
        }),
      );
      await hosted.complete(
        request({ purpose: 'classifier', tools: [] }),
        newTrace(),
        Date.now() + 60000,
      );
      delete process.env.AI_CLASSIFIER_MAX_TOKENS;
      const body = sentBody();
      expect(body.max_tokens).toBe(96);
      expect(body.top_k).toBe(20);
      expect(body).not.toHaveProperty('reasoning_effort');
      expect(hosted.byok).toBe(false);
    });
  });

  describe('runtime errors', () => {
    it('classifies a BYOK failure, keeps only a fixed message and does not retry it', async () => {
      const logged = jest.spyOn(Logger.prototype, 'error');
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          failed(
            429,
            '{"error":{"code":"insufficient_quota","message":"secret detail"}}',
          ),
        ) as any;
      const trace = newTrace();

      const raw = await createByokProvider('openai', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
        { maxRetries: 2 },
      );

      expect(raw).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(trace).toEqual(
        expect.objectContaining({
          result: 'http_error',
          httpStatus: 429,
          failure: 'quota_exhausted',
          error: 'HTTP 429 from openai',
        }),
      );
      expect(JSON.stringify(logged.mock.calls)).not.toContain('secret detail');
    });

    it('retries a plain rate limit and leaves the key status alone', async () => {
      jest.useFakeTimers();
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          failed(429, '{"error":{"type":"rate_limit_error"}}'),
        )
        .mockResolvedValueOnce(chatReply({ content: 'ok' })) as any;
      const trace = newTrace();

      const pending = createByokProvider('anthropic', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
        { maxRetries: 1 },
      );
      await jest.runAllTimersAsync();
      await pending;
      jest.useRealTimers();

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(trace.failure).toBeUndefined();
      expect(trace.result).toBe('ok');
    });

    it('waits the RetryInfo delay from the body when no header is sent', async () => {
      jest.useFakeTimers();
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(failed(429, geminiRateLimit('2s')))
        .mockResolvedValueOnce(chatReply({ content: 'ok' })) as any;
      const trace = newTrace();

      const pending = createByokProvider('gemini', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
        { maxRetries: 1 },
      );
      await jest.advanceTimersByTimeAsync(1999);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      jest.useRealTimers();

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(trace.result).toBe('ok');
    });

    it('stops without waiting when the Retry-After header exceeds the cap', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ...failed(429, '{"error":{"type":"rate_limit_error"}}'),
        headers: {
          get: (name: string) => (name === 'retry-after' ? '30' : null),
        },
      }) as any;
      const trace = newTrace();

      const raw = await createByokProvider('anthropic', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
        { maxRetries: 2 },
      );

      expect(raw).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(trace.result).toBe('http_error');
    });

    it('stops without waiting when the body hint exceeds the time left', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(failed(429, geminiRateLimit('27s'))) as any;
      const trace = newTrace();

      const raw = await createByokProvider('gemini', identity).complete(
        request(),
        trace,
        Date.now() + 10000,
        { maxRetries: 2 },
      );

      expect(raw).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(trace.result).toBe('http_error');
      expect(trace.failure).toBeUndefined();
    });

    it('waits the delay named in an OpenAI rate limit message', async () => {
      jest.useFakeTimers();
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          failed(
            429,
            '{"error":{"code":"rate_limit_exceeded","message":"Rate limit reached. Please try again in 1.5s."}}',
          ),
        )
        .mockResolvedValueOnce(chatReply({ content: 'ok' })) as any;
      const trace = newTrace();

      const pending = createByokProvider('openai', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
        { maxRetries: 1 },
      );
      await jest.advanceTimersByTimeAsync(1499);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      jest.useRealTimers();

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(trace.result).toBe('ok');
    });

    it('leaves a BYOK 400 unclassified and keeps only the provider code', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          failed(
            400,
            '{"error":{"type":"invalid_request_error","message":"secret detail"}}',
          ),
        ) as any;
      const trace = newTrace();
      await createByokProvider('anthropic', identity).complete(
        request(),
        trace,
        Date.now() + 60000,
      );
      expect(trace.failure).toBeUndefined();
      expect(trace.errorCode).toBe('invalid_request_error');
      expect(JSON.stringify(trace)).not.toContain('secret detail');
    });

    it('keeps the hosted body in the trace as before', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(failed(400, 'bad things')) as any;
      const hosted = new HostedAiProvider(
        'company-1',
        buildHostedConfig({
          profile: undefined,
          host: 'http://hosted',
          apiKey: 'k',
          model: 'm',
          temperature: 0.7,
          topP: 0.9,
          maxTokens: 2048,
          maxTokensField: undefined,
          retryFrequencyPenalty: 0.5,
          extraBody: undefined,
        }),
      );
      const trace = newTrace();
      await hosted.complete(request(), trace, Date.now() + 60000);
      expect(trace.error).toBe('bad things');
      expect(trace.failure).toBeUndefined();
    });

    const hangingFetch = () =>
      jest.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ) as any;

    it('aborts a BYOK call at 60s even when the hosted env allows longer', async () => {
      jest.useFakeTimers();
      process.env.AI_REQUEST_TIMEOUT_MS = '300000';
      const warned = jest.spyOn(Logger.prototype, 'warn');
      global.fetch = hangingFetch();
      const trace = newTrace();

      const pending = createByokProvider('anthropic', identity)
        .complete(request(), trace, Date.now() + 600000, { maxRetries: 0 })
        .catch((err: unknown) => err);
      await jest.advanceTimersByTimeAsync(59999);
      expect(warned).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      jest.useRealTimers();
      delete process.env.AI_REQUEST_TIMEOUT_MS;

      expect(warned).toHaveBeenCalledWith(
        'AI provider anthropic timed out after 60000ms for company company-1',
      );
    });

    it('keeps the env timeout for a hosted call', async () => {
      jest.useFakeTimers();
      process.env.AI_REQUEST_TIMEOUT_MS = '300000';
      global.fetch = hangingFetch();
      const hosted = new HostedAiProvider(
        'company-1',
        buildHostedConfig({
          profile: undefined,
          host: 'http://hosted',
          apiKey: 'k',
          model: 'm',
          temperature: 0.7,
          topP: 0.9,
          maxTokens: 2048,
          maxTokensField: undefined,
          retryFrequencyPenalty: 0.5,
          extraBody: undefined,
        }),
      );
      let settled = false;
      const pending = hosted
        .complete(request(), newTrace(), Date.now() + 600000, {
          maxRetries: 0,
        })
        .catch((err: unknown) => err)
        .finally(() => {
          settled = true;
        });
      await jest.advanceTimersByTimeAsync(60000);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(240000);
      await pending;
      jest.useRealTimers();
      delete process.env.AI_REQUEST_TIMEOUT_MS;

      expect(settled).toBe(true);
    });

    it('refuses to call a BYOK provider with no usable key', async () => {
      global.fetch = jest.fn() as any;
      const trace = newTrace();
      const provider = createByokProvider('openai', {
        ...identity,
        apiKey: '',
      });
      expect(provider.isConfigured()).toBe(false);
      expect(
        await provider.complete(request(), trace, Date.now() + 1000),
      ).toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
      expect(trace.result).toBe('not_configured');
    });
  });

  describe('save check', () => {
    const toolCall = (name: string) =>
      chatReply({
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name, arguments: '{}' } },
        ],
      });

    it.each([
      ['openai', { type: 'function', function: { name: CHECK_TOOL } }],
      ['gemini', 'required'],
    ] as const)('forces the check tool on %s', async (name, choice) => {
      global.fetch = jest.fn().mockResolvedValue(toolCall(CHECK_TOOL)) as any;
      expect(await createByokProvider(name, identity).check()).toBe('ok');
      expect(sentBody().tool_choice).toEqual(choice);
      expect(sentBody().tools[0].function.name).toBe(CHECK_TOOL);
    });

    it('forces the check tool on anthropic', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        ok({
          content: [
            { type: 'tool_use', id: 't1', name: CHECK_TOOL, input: {} },
          ],
          stop_reason: 'tool_use',
        }),
      ) as any;
      expect(await createByokProvider('anthropic', identity).check()).toBe(
        'ok',
      );
      const body = sentBody();
      expect(body.tool_choice.type).toBe('auto');
      expect(['tool', 'any']).not.toContain(body.tool_choice.type);
      expect(body.tool_choice).not.toHaveProperty('name');
      expect(body.tools[0]).toMatchObject({
        name: CHECK_TOOL,
        strict: true,
        input_schema: { additionalProperties: false, required: ['word'] },
      });
      const userText = body.messages[0].content.map(
        (block: { text: string }) => block.text,
      );
      expect(userText[userText.length - 1]).toContain(CHECK_TOOL);
      for (const key of ['temperature', 'top_p', 'top_k', 'thinking']) {
        expect(body).not.toHaveProperty(key);
      }
    });

    it.each([
      [failed(401, '{}'), 'invalid_key'],
      [
        failed(404, '{"error":{"code":"model_not_found"}}'),
        'model_unavailable',
      ],
      [failed(402, '{}'), 'quota_exhausted'],
      [failed(400, '{"error":{"message":"tools not supported"}}'), 'no_tools'],
      [
        failed(400, '{"error":{"message":"Function calling is not enabled"}}'),
        'no_tools',
      ],
      [failed(400, '{"error":{"message":"Invalid max_tokens"}}'), 'rejected'],
      [failed(400, '{}'), 'rejected'],
      [failed(503, '{}'), 'unreachable'],
      [chatReply({ content: 'I cannot' }), 'no_tools'],
    ])('reports %j as %s', async (response, outcome) => {
      global.fetch = jest.fn().mockResolvedValue(response) as any;
      expect(await createByokProvider('openai', identity).check()).toBe(
        outcome,
      );
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('logs a BYOK check timeout after 30s and reports unreachable', async () => {
      jest.useFakeTimers();
      const warned = jest.spyOn(Logger.prototype, 'warn');
      global.fetch = jest.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ) as any;

      const pending = createByokProvider('anthropic', identity).check();
      await jest.advanceTimersByTimeAsync(29999);
      expect(warned).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      const outcome = await pending;
      jest.useRealTimers();

      expect(outcome).toBe('unreachable');
      expect(warned).toHaveBeenCalledWith(
        'AI provider anthropic timed out after 30000ms for company company-1',
      );
    });

    it('reports a network failure as unreachable', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('down')) as any;
      expect(await createByokProvider('gemini', identity).check()).toBe(
        'unreachable',
      );
    });
  });

  describe('model lists', () => {
    it('hides non-chat OpenAI models', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        ok({
          data: [
            'gpt-5',
            'gpt-image-1',
            'dall-e-3',
            'gpt-4o-transcribe',
            'gpt-realtime',
            'tts-1',
            'whisper-1',
            'text-embedding-3-small',
            'omni-moderation-latest',
            'gpt-4.1-mini',
          ].map((id) => ({ id })),
        }),
      ) as any;
      const models = await createByokProvider('openai', identity).listModels();
      expect(models.map((m) => m.id)).toEqual(['gpt-4.1-mini', 'gpt-5']);
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
        'https://api.openai.com/v1/models',
      );
    });

    it('lists Gemini models by header, keeps generateContent ones and strips the prefix', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          ok({
            models: [
              {
                name: 'models/gemini-pro',
                displayName: 'Gemini Pro',
                inputTokenLimit: 1000,
                outputTokenLimit: 100,
                supportedGenerationMethods: ['generateContent'],
              },
              {
                name: 'models/embedding',
                supportedGenerationMethods: ['embedContent'],
              },
            ],
            nextPageToken: 'next',
          }),
        )
        .mockResolvedValueOnce(
          ok({
            models: [
              {
                name: 'models/gemini-flash',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
        ) as any;

      const models = await createByokProvider('gemini', identity).listModels();

      expect(models).toEqual([
        {
          id: 'gemini-pro',
          name: 'Gemini Pro',
          maxInputTokens: 1000,
          maxOutputTokens: 100,
        },
        {
          id: 'gemini-flash',
          name: 'gemini-flash',
          maxInputTokens: null,
          maxOutputTokens: null,
        },
      ]);
      const [firstUrl, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(firstUrl).toContain(
        'https://generativelanguage.googleapis.com/v1beta/models?',
      );
      expect(firstUrl).not.toContain('key=');
      expect(init.headers['x-goog-api-key']).toBe('sk-company-key');
      expect((global.fetch as jest.Mock).mock.calls[1][0]).toContain(
        'pageToken=next',
      );
    });

    it('hides Gemini speech, media, robotics and agent models', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        ok({
          models: [
            'models/gemini-2.5-flash',
            'models/gemini-2.5-flash-preview-tts',
            'models/gemini-3-pro-image',
            'models/lyria-3.5',
            'models/gemini-3.5-transcribe',
            'models/deep-research-preview-04-2026',
          ].map((name) => ({
            name,
            supportedGenerationMethods: ['generateContent'],
          })),
        }),
      ) as any;
      const models = await createByokProvider('gemini', identity).listModels();
      expect(models.map((m) => m.id)).toEqual(['gemini-2.5-flash']);
    });

    it('lists active Anthropic models across pages', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          ok({
            data: [
              {
                id: 'claude-a',
                display_name: 'Claude A',
                lifecycle: 'active',
                max_input_tokens: 200000,
                max_tokens: 64000,
              },
              { id: 'claude-old', lifecycle: 'deprecated' },
            ],
            has_more: true,
            last_id: 'claude-old',
          }),
        )
        .mockResolvedValueOnce(
          ok({ data: [{ id: 'claude-b' }], has_more: false }),
        ) as any;

      const models = await createByokProvider(
        'anthropic',
        identity,
      ).listModels();

      expect(models.map((m) => m.id)).toEqual(['claude-a', 'claude-b']);
      expect(models[0]).toEqual({
        id: 'claude-a',
        name: 'Claude A',
        maxInputTokens: 200000,
        maxOutputTokens: 64000,
      });
      const [firstUrl, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(new URL(firstUrl).searchParams.has('lifecycle')).toBe(false);
      expect(init.headers['anthropic-version']).toBe('2026-10-21');
      expect((global.fetch as jest.Mock).mock.calls[1][0]).toContain(
        'after_id=claude-old',
      );
    });

    it('logs only the provider error type when a list fails', async () => {
      const warned = jest.spyOn(Logger.prototype, 'warn');
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          failed(
            400,
            '{"type":"error","error":{"type":"invalid_request_error","message":"lifecycle: Input should be a valid list"}}',
          ),
        ) as any;
      await expect(
        createByokProvider('anthropic', identity).listModels(),
      ).rejects.toMatchObject({ outcome: 'unreachable', httpStatus: 400 });
      expect(warned.mock.calls[0][0]).toContain('(invalid_request_error)');
      expect(warned.mock.calls[0][0]).not.toContain('lifecycle');
    });

    it('throws only the classified outcome when a list fails', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          failed(401, '{"error":{"message":"secret"}}'),
        ) as any;
      await expect(
        createByokProvider('openai', identity).listModels(),
      ).rejects.toMatchObject({ outcome: 'invalid_key', httpStatus: 401 });
    });
  });
});
