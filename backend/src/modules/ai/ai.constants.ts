import { SubscriptionTier } from '../companies/entities/company.entity';
import type {
  AiCheckOutcome,
  AiKeyFailure,
  AiKeyStatus,
  ByokProviderName,
} from './ai-provider';

export const AI_KEY_ENV = 'AI_KEY_ENC_KEY';

// Statuses that keep the key in use; a quota failure is retried every turn until a call succeeds.
export const USABLE_KEY_STATUSES: readonly AiKeyStatus[] = [
  'valid',
  'quota_exhausted',
];

export const isUsableKeyStatus = (
  status: AiKeyStatus | null | undefined,
): boolean => !!status && USABLE_KEY_STATUSES.includes(status);

export const BYOK_TIERS: readonly SubscriptionTier[] = [
  SubscriptionTier.PRO,
  SubscriptionTier.ENTERPRISE,
];

// Shown when a save check or a model list fails; the provider's own text never reaches the client.
export const CHECK_MESSAGES: Record<Exclude<AiCheckOutcome, 'ok'>, string> = {
  invalid_key: 'The key was rejected by the provider',
  no_tools: 'This model cannot use tools',
  model_unavailable: 'This model is not available for this key',
  unreachable: 'Could not reach the provider, try again',
  quota_exhausted: 'The provider account has no quota',
};

export const PROVIDER_NAMES: Record<ByokProviderName, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
};

export const AI_KEY_TAB_LABEL = 'Your AI key';

export const AI_KEY_PAGE_PATH = '/company?tab=ai-key';

const FAILURE_DETAILS: Record<AiKeyFailure, (providerName: string) => string> =
  {
    invalid_key: (providerName) => `${providerName} rejected your AI key.`,
    model_unavailable: (providerName) =>
      `The chosen model is no longer available on your ${providerName} account.`,
    quota_exhausted: (providerName) =>
      `Your ${providerName} account, the one your AI key belongs to, has run out of quota.`,
  };

const PAUSED_UNTIL_SAVED = `AI replies are paused until a working key is saved in the ${AI_KEY_TAB_LABEL} tab on the Company page.`;

// What happens to replies after each failure; a quota failure keeps the key and retries every turn.
const FAILURE_OUTCOMES: Record<AiKeyFailure, string> = {
  invalid_key: PAUSED_UNTIL_SAVED,
  model_unavailable: PAUSED_UNTIL_SAVED,
  quota_exhausted:
    'AI replies resume on their own once that account has quota again.',
};

export const FAILURE_LOG_OUTCOMES: Record<AiKeyFailure, string> = {
  invalid_key: 'AI replies are paused until a working key is saved',
  model_unavailable: 'AI replies are paused until a working key is saved',
  quota_exhausted:
    'the key account has no quota; AI replies resume when it does',
};

export const failureAlert = (
  failure: AiKeyFailure,
  providerName: string,
): string =>
  `${FAILURE_DETAILS[failure](providerName)} ${FAILURE_OUTCOMES[failure]}`;
