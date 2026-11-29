import { SubscriptionTier } from '../companies/entities/company.entity';
import type { AiCheckOutcome, AiKeyFailure, AiKeyStatus } from './ai-provider';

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

export const FAILURE_DETAILS: Record<AiKeyFailure, string> = {
  invalid_key: 'The provider rejected the key.',
  model_unavailable: 'The chosen model is no longer available for this key.',
  quota_exhausted: 'The provider account has no quota left.',
};

export const AI_KEY_TAB_LABEL = 'Your AI key';

export const AI_KEY_PAGE_PATH = '/company?tab=ai-key';

const PAUSED_UNTIL_SAVED = `Automatic WhatsApp replies are paused until a working key is saved in the ${AI_KEY_TAB_LABEL} tab on the Company page.`;

// What happens to replies after each failure; a quota failure keeps the key and retries every turn.
export const FAILURE_OUTCOMES: Record<AiKeyFailure, string> = {
  invalid_key: PAUSED_UNTIL_SAVED,
  model_unavailable: PAUSED_UNTIL_SAVED,
  quota_exhausted:
    'Automatic WhatsApp replies resume on their own once the provider account has quota again.',
};

export const FAILURE_LOG_OUTCOMES: Record<AiKeyFailure, string> = {
  invalid_key: 'automatic replies are paused until a working key is saved',
  model_unavailable:
    'automatic replies are paused until a working key is saved',
  quota_exhausted:
    'the provider account has no quota; replies resume when it does',
};

export const failureAlert = (failure: AiKeyFailure): string =>
  `${FAILURE_DETAILS[failure]} ${FAILURE_OUTCOMES[failure]}`;
