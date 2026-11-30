import Service, { service } from '@ember/service';

// Every BYOK endpoint path lives here, so a contract change is one edit.
const PATHS = {
  config: '/ai/provider',
  models: '/ai/provider/models',
  toggle: '/ai/provider/toggle',
};

export const PROVIDERS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'gemini', label: 'Gemini' },
];

export const GENERIC_ERROR = 'Something went wrong. Please try again.';

// The backend's fixed messages; anything else is replaced so raw provider text never shows.
const KNOWN_ERRORS = [
  'The key was rejected by the provider',
  'This model cannot use tools',
  'This model is not available for this key',
  'Could not reach the provider, try again',
  'The provider account has no quota',
  'Enter the API key for this provider',
  'Saving an AI key is not available right now',
  'This plan does not include this feature',
  'Save a key before turning it on',
  'The provider rejected the request for this model',
];

export function providerLabel(value) {
  return PROVIDERS.find((p) => p.value === value)?.label ?? value ?? '';
}

export function fixedErrorMessage(error, fallback = GENERIC_ERROR) {
  const raw = typeof error?.message === 'string' ? error.message.trim() : '';
  const known = KNOWN_ERRORS.find((text) => raw.replace(/\.$/, '') === text);
  return known ? `${known}.` : fallback;
}

function unwrap(result) {
  return result?.data ?? null;
}

function normalizeModel(model) {
  return {
    id: model.id,
    name: model.name || model.id,
    maxInputTokens: model.maxInputTokens ?? null,
    maxOutputTokens: model.maxOutputTokens ?? null,
  };
}

export default class AiProviderService extends Service {
  @service auth;

  async get() {
    return unwrap(await this.auth.fetchJson(PATHS.config));
  }

  // Leaving apiKey out lists models for the stored key.
  async listModels(provider, apiKey) {
    const body = apiKey ? { provider, apiKey } : { provider };
    const data = unwrap(
      await this.auth.fetchJson(PATHS.models, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    );
    const list = Array.isArray(data) ? data : (data?.models ?? []);
    return list.filter((m) => m?.id).map(normalizeModel);
  }

  async save(provider, model, apiKey) {
    const body = apiKey ? { provider, model, apiKey } : { provider, model };
    return unwrap(
      await this.auth.fetchJson(PATHS.config, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    );
  }

  async toggle(enabled) {
    return unwrap(
      await this.auth.fetchJson(PATHS.toggle, {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }),
    );
  }

  async remove() {
    return unwrap(
      await this.auth.fetchJson(PATHS.config, { method: 'DELETE' }),
    );
  }
}
