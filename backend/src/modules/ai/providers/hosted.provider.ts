import { envInt } from '@shared/utils/env.util';
import type { ChatMessage } from '../ai-types';
import {
  AiModelOption,
  CompletionRequest,
  HostedAiConfig,
  buildCompletionBody,
  isHostedConfigured,
  reasoningText,
  toolCallTextPattern,
} from '../ai-provider';
import { OpenAiFormatProvider } from './openai-format.provider';

// The env-configured model; its request shape comes from AI_PROVIDER_PROFILE.
export class HostedAiProvider extends OpenAiFormatProvider {
  readonly kind = 'hosted';
  readonly byok = false;
  readonly warnings: readonly string[];
  protected readonly host: string;

  constructor(
    companyId: string,
    private readonly config: HostedAiConfig,
  ) {
    super({
      companyId,
      apiKey: config.apiKey,
      model: config.model,
      keyCiphertext: null,
    });
    this.host = config.host;
    this.warnings = config.warnings;
  }

  get label(): string {
    return this.config.profile.name;
  }

  isConfigured(): boolean {
    return isHostedConfigured(this.config);
  }

  // A label or a summary needs few visible tokens, but a reasoning model thinks first: the caps leave room for that and a configured effort drops to low.
  protected buildBody(request: CompletionRequest): Record<string, unknown> {
    const body = buildCompletionBody(this.config, request);
    if (request.purpose === 'classifier') {
      body[this.config.maxTokensField] = envInt(
        'AI_CLASSIFIER_MAX_TOKENS',
        512,
        1,
      );
    } else if (request.purpose === 'summary') {
      body[this.config.maxTokensField] = envInt(
        'AI_SUMMARY_MAX_TOKENS',
        600,
        1,
      );
    } else {
      return body;
    }
    if ('reasoning_effort' in body) body['reasoning_effort'] = 'low';
    delete body['thinking'];
    const kwargs = body['chat_template_kwargs'];
    if (kwargs && typeof kwargs === 'object' && !Array.isArray(kwargs)) {
      body['chat_template_kwargs'] = { ...kwargs, enable_thinking: false };
    }
    return body;
  }

  reasoningText(message: ChatMessage): string | null {
    return reasoningText(this.config.profile, message);
  }

  toolCallTextPattern(): RegExp | null {
    return toolCallTextPattern(this.config.profile);
  }

  listModels(): Promise<AiModelOption[]> {
    return Promise.resolve(
      this.model
        ? [
            {
              id: this.model,
              name: this.model,
              maxInputTokens: null,
              maxOutputTokens: null,
            },
          ]
        : [],
    );
  }
}
