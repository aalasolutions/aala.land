import { classifyProviderError, errorCodes } from './ai-errors';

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

  it('reads codes from a wrapped array body', () => {
    expect(errorCodes([{ error: { code: 'a', status: 'B' } }])).toEqual(
      new Set(['a', 'B']),
    );
  });
});
