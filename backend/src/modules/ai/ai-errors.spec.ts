import {
  classifyProviderError,
  errorCodes,
  errorCode,
  mentionsTools,
  retryHintMs,
} from './ai-errors';

const geminiQuota = (quotaId: string) => ({
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [{ quotaId, quotaValue: '250' }],
      },
      {
        '@type': 'type.googleapis.com/google.rpc.RetryInfo',
        retryDelay: '27s',
      },
    ],
  },
});

describe('classifyProviderError', () => {
  it.each([
    [401, {}, 'invalid_key'],
    [403, {}, 'invalid_key'],
    [
      400,
      { error: { details: [{ reason: 'API_KEY_INVALID' }] } },
      'invalid_key',
    ],
    [404, { error: { code: 'model_not_found' } }, 'model_unavailable'],
    [404, {}, 'model_unavailable'],
    [402, { error: { type: 'billing_error' } }, 'quota_exhausted'],
    [429, { error: { code: 'insufficient_quota' } }, 'quota_exhausted'],
    [429, { error: { type: 'insufficient_quota' } }, 'quota_exhausted'],
    [429, { error: { code: 'credit_balance_exhausted' } }, 'quota_exhausted'],
    [
      429,
      {
        error: {
          type: 'rate_limit_error',
          details: { error_code: 'enforced_spend_limit_reached' },
        },
      },
      'quota_exhausted',
    ],
    [429, [{ error: { code: 'quota_exceeded' } }], 'quota_exhausted'],
  ])('maps HTTP %i %j to %s', (status, body, expected) => {
    expect(classifyProviderError(status, body)).toBe(expected);
  });

  it.each([
    [429, { error: { type: 'rate_limit_error' } }],
    [429, { error: { code: 'rate_limit_exceeded' } }],
    [500, {}],
    [529, { error: { type: 'overloaded_error' } }],
    [400, { error: { type: 'invalid_request_error' } }],
    [503, null],
  ])(
    'leaves HTTP %i %j unclassified so the status never changes',
    (status, body) => {
      expect(classifyProviderError(status, body)).toBeNull();
    },
  );

  it('treats a Gemini per-day quota failure as exhausted quota', () => {
    expect(
      classifyProviderError(
        429,
        geminiQuota('GenerateRequestsPerDayPerProjectPerModel-FreeTier'),
      ),
    ).toBe('quota_exhausted');
  });

  it('leaves a Gemini per-minute quota failure as a rate limit', () => {
    expect(
      classifyProviderError(
        429,
        geminiQuota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'),
      ),
    ).toBeNull();
  });

  it('leaves a Gemini 429 with no details as a rate limit', () => {
    expect(
      classifyProviderError(429, {
        error: { code: 429, status: 'RESOURCE_EXHAUSTED' },
      }),
    ).toBeNull();
  });

  it('reads codes from a wrapped array body', () => {
    expect(errorCodes([{ error: { code: 'a', status: 'B' } }])).toEqual(
      new Set(['a', 'B']),
    );
  });
});

describe('retryHintMs', () => {
  it.each([
    [geminiQuota('PerMinute'), 27000],
    [
      [
        {
          error: {
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                retryDelay: '0.5s',
              },
            ],
          },
        },
      ],
      500,
    ],
    [{ error: { message: 'Please try again in 1.5s.' } }, 1500],
    [{ error: { message: 'Please try again in 20ms.' } }, 20],
    [{ error: { message: 'Rate limit reached.' } }, null],
    [null, null],
  ])('reads %j as %p', (body, expected) => {
    expect(retryHintMs(body)).toBe(expected);
  });
});

describe('errorCode', () => {
  it('reads an Anthropic error type without the message', () => {
    expect(
      errorCode({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'lifecycle: Input should be a valid list',
        },
      }),
    ).toBe('invalid_request_error');
  });

  it('reads a Gemini error status when the code is numeric', () => {
    expect(
      errorCode({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Invalid page size',
        },
      }),
    ).toBe('INVALID_ARGUMENT');
  });

  it('returns null without an error object or a string identifier', () => {
    expect(errorCode(null)).toBeNull();
    expect(errorCode({ ok: true })).toBeNull();
    expect(errorCode({ error: { message: 'sk-proj-abcd' } })).toBeNull();
  });
});

describe('mentionsTools', () => {
  it.each([
    [{ error: { message: 'Tools are not supported' } }, true],
    [{ error: { message: 'FUNCTION calling is disabled' } }, true],
    [{ error: { message: 'Invalid max_tokens' } }, false],
    [null, false],
  ])('reads %j as %p', (body, expected) => {
    expect(mentionsTools(body)).toBe(expected);
  });
});
