import type { CompletionRequest } from '../ai-provider';
import { BaseAiProvider } from './base.provider';

// Max tokens for a BYOK reply; reasoning models spend part of it before the visible text.
export const BYOK_MAX_TOKENS = 8192;

// The classifier and the summarizer need few visible tokens, but a reasoning model thinks first.
export const BYOK_CLASSIFIER_MAX_TOKENS = 2048;

export const byokMaxTokens = (request: CompletionRequest): number =>
  request.purpose === 'classifier' || request.purpose === 'summary'
    ? BYOK_CLASSIFIER_MAX_TOKENS
    : BYOK_MAX_TOKENS;

// POST {host}/chat/completions with a bearer key: the hosted model, OpenAI and Gemini.
export abstract class OpenAiFormatProvider extends BaseAiProvider {
  protected abstract readonly host: string;

  protected completionUrl(): string {
    return `${this.host}/chat/completions`;
  }

  protected headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.identity.apiKey}` };
  }
}

// Fixed BYOK body: no extra body, no sampling settings, no frequency penalty.
export abstract class ByokOpenAiFormatProvider extends OpenAiFormatProvider {
  readonly byok = true;
  protected abstract readonly maxTokensField:
    | 'max_tokens'
    | 'max_completion_tokens';
  protected abstract forcedToolChoice(name: string): unknown;

  protected buildBody(request: CompletionRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: request.messages,
      stream: false,
      [this.maxTokensField]: byokMaxTokens(request),
    };
    if (request.tools.length > 0) {
      body['tools'] = request.tools;
      if (!request.allowTools) body['tool_choice'] = 'none';
      else if (request.forceTool) {
        body['tool_choice'] = this.forcedToolChoice(request.forceTool);
      }
    }
    return body;
  }
}
