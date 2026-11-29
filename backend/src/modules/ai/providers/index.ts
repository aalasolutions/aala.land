import type { ByokProviderName } from '../ai-provider';
import { AnthropicProvider } from './anthropic.provider';
import type { BaseAiProvider, ProviderIdentity } from './base.provider';
import { GeminiProvider } from './gemini.provider';
import { OpenAiProvider } from './openai.provider';

const BYOK_ADAPTERS: Record<
  ByokProviderName,
  new (identity: ProviderIdentity) => BaseAiProvider
> = {
  openai: OpenAiProvider,
  anthropic: AnthropicProvider,
  gemini: GeminiProvider,
};

export function createByokProvider(
  name: ByokProviderName,
  identity: ProviderIdentity,
): BaseAiProvider {
  return new BYOK_ADAPTERS[name](identity);
}

export { HostedAiProvider } from './hosted.provider';
export { stripGeminiModelPrefix } from './gemini.provider';
