import type { AiModelOption } from '../ai-provider';
import { ByokOpenAiFormatProvider } from './openai-format.provider';

export const OPENAI_HOST = 'https://api.openai.com/v1';

// Model ids that are not chat models with tool calling.
const NON_CHAT_MODEL_PARTS = [
  'gpt-image',
  'dall-e',
  '-transcribe',
  '-realtime',
  'tts',
  'whisper',
  'embedding',
  'moderation',
];

export const isOpenAiChatModel = (id: string): boolean =>
  !NON_CHAT_MODEL_PARTS.some((part) => id.includes(part));

export class OpenAiProvider extends ByokOpenAiFormatProvider {
  readonly kind = 'openai';
  protected readonly host = OPENAI_HOST;
  protected readonly maxTokensField = 'max_completion_tokens';

  protected forcedToolChoice(name: string): unknown {
    return { type: 'function', function: { name } };
  }

  async listModels(): Promise<AiModelOption[]> {
    const json = (await this.getJson(
      `${this.host}/models`,
      this.headers(),
    )) as {
      data?: { id?: unknown }[];
    };
    return (json.data ?? [])
      .map((model) => (typeof model?.id === 'string' ? model.id : ''))
      .filter((id) => id && isOpenAiChatModel(id))
      .sort()
      .map((id) => ({
        id,
        name: id,
        maxInputTokens: null,
        maxOutputTokens: null,
      }));
  }
}
