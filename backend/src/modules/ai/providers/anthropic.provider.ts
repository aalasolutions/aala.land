import type { ChatCompletion } from '../ai-types';
import type { AiModelOption, CompletionRequest } from '../ai-provider';
import {
  BaseAiProvider,
  MAX_MODEL_PAGES,
  MODEL_PAGE_SIZE,
  numberOrNull,
} from './base.provider';
import { byokMaxTokens } from './openai-format.provider';
import { fromAnthropicResponse, toAnthropicRequest } from './anthropic-convert';

export const ANTHROPIC_HOST = 'https://api.anthropic.com';

export const ANTHROPIC_VERSION = '2026-10-21';

interface AnthropicModel {
  id?: unknown;
  display_name?: unknown;
  lifecycle?: unknown;
  max_input_tokens?: unknown;
  max_tokens?: unknown;
}

// Native Messages API; requests and replies are converted so the loop sees OpenAI chat format.
export class AnthropicProvider extends BaseAiProvider {
  readonly kind = 'anthropic';
  readonly byok = true;
  protected readonly reasoningFields: readonly string[] = ['reasoning'];

  protected completionUrl(): string {
    return `${ANTHROPIC_HOST}/v1/messages`;
  }

  protected headers(): Record<string, string> {
    return {
      'x-api-key': this.identity.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    };
  }

  protected buildBody(request: CompletionRequest): Record<string, unknown> {
    return {
      ...toAnthropicRequest(request, this.model, byokMaxTokens(request)),
    };
  }

  protected parseCompletion(json: unknown): ChatCompletion {
    return fromAnthropicResponse(json);
  }

  async listModels(): Promise<AiModelOption[]> {
    const models: AiModelOption[] = [];
    let afterId = '';
    for (let page = 0; page < MAX_MODEL_PAGES; page++) {
      const query = new URLSearchParams({
        limit: String(MODEL_PAGE_SIZE),
        lifecycle: 'active',
      });
      if (afterId) query.set('after_id', afterId);
      const json = (await this.getJson(
        `${ANTHROPIC_HOST}/v1/models?${query}`,
        this.headers(),
      )) as { data?: AnthropicModel[]; has_more?: unknown; last_id?: unknown };
      for (const model of json.data ?? []) {
        if (typeof model.id !== 'string') continue;
        if (model.lifecycle !== undefined && model.lifecycle !== 'active') {
          continue;
        }
        models.push({
          id: model.id,
          name:
            typeof model.display_name === 'string'
              ? model.display_name
              : model.id,
          maxInputTokens: numberOrNull(model.max_input_tokens),
          maxOutputTokens: numberOrNull(model.max_tokens),
        });
      }
      afterId =
        json.has_more === true && typeof json.last_id === 'string'
          ? json.last_id
          : '';
      if (!afterId) break;
    }
    return models;
  }
}
