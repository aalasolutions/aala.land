import type { AiKeyFailure } from './ai-provider';

// Codes from the OpenAI, Anthropic and Gemini error references that mean the account has no money or quota left.
const QUOTA_CODES: ReadonlySet<string> = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'enforced_spend_limit_reached',
  'billing_error',
  'payment_required',
  'quota_exceeded',
]);

const MODEL_CODES: ReadonlySet<string> = new Set(['model_not_found']);

const KEY_CODES: ReadonlySet<string> = new Set([
  'invalid_api_key',
  'authentication_error',
  'authentication',
  'API_KEY_INVALID',
]);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

// Gemini's OpenAI endpoint may wrap the error in an array; every string code field is collected.
export function errorCodes(body: unknown): Set<string> {
  const codes = new Set<string>();
  const items = Array.isArray(body) ? body : [body];
  for (const item of items) {
    const error = asRecord(asRecord(item)?.error);
    if (!error) continue;
    for (const field of ['code', 'type', 'status']) {
      const value = error[field];
      if (typeof value === 'string') codes.add(value);
    }
    const details = error['details'];
    const errorCode = asRecord(details)?.['error_code'];
    if (typeof errorCode === 'string') codes.add(errorCode);
    if (Array.isArray(details)) {
      for (const detail of details) {
        const reason = asRecord(detail)?.['reason'];
        if (typeof reason === 'string') codes.add(reason);
      }
    }
  }
  return codes;
}

const hasAny = (codes: Set<string>, known: ReadonlySet<string>): boolean =>
  [...codes].some((code) => known.has(code));

// A key fault changes the stored status; anything else (rate limit, 5xx, a bad request) leaves it alone.
export function classifyProviderError(
  status: number,
  body: unknown,
): AiKeyFailure | null {
  const codes = errorCodes(body);
  if (status === 401 || status === 403 || hasAny(codes, KEY_CODES)) {
    return 'invalid_key';
  }
  if (status === 402 || hasAny(codes, QUOTA_CODES)) return 'quota_exhausted';
  if (status === 404 || hasAny(codes, MODEL_CODES)) return 'model_unavailable';
  return null;
}

export function parseErrorBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
