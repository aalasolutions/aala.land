import type { AiModelOption } from '../ai-provider';
import {
  MAX_MODEL_PAGES,
  MODEL_PAGE_SIZE,
  numberOrNull,
} from './base.provider';
import { ByokOpenAiFormatProvider } from './openai-format.provider';

export const GEMINI_HOST =
  'https://generativelanguage.googleapis.com/v1beta/openai';

const GEMINI_MODELS_URL =
  'https://generativelanguage.googleapis.com/v1beta/models';

export const stripGeminiModelPrefix = (id: string): string =>
  id.replace(/^models\//, '');

export const GEMINI_NON_CHAT_MODEL_MARKERS = [
  'tts',
  'image',
  'banana',
  'lyria',
  'transcribe',
  'robotics',
  'computer-use',
  'antigravity',
  'deep-research',
];

// Google lists speech, media, robotics and agent models under generateContent too.
export const isGeminiChatModel = (id: string): boolean => {
  const lower = id.toLowerCase();
  return !GEMINI_NON_CHAT_MODEL_MARKERS.some((marker) =>
    lower.includes(marker),
  );
};

interface GeminiModel {
  name?: unknown;
  displayName?: unknown;
  inputTokenLimit?: unknown;
  outputTokenLimit?: unknown;
  supportedGenerationMethods?: unknown;
}

export class GeminiProvider extends ByokOpenAiFormatProvider {
  readonly kind = 'gemini';
  protected readonly host = GEMINI_HOST;
  protected readonly maxTokensField = 'max_tokens';

  // With the single check tool, required forces that tool.
  protected forcedToolChoice(): unknown {
    return 'required';
  }

  // The native list carries generation methods and limits; the key goes in a header, never the query string.
  async listModels(): Promise<AiModelOption[]> {
    const models: AiModelOption[] = [];
    let pageToken = '';
    for (let page = 0; page < MAX_MODEL_PAGES; page++) {
      const query = new URLSearchParams({ pageSize: String(MODEL_PAGE_SIZE) });
      if (pageToken) query.set('pageToken', pageToken);
      const json = (await this.getJson(`${GEMINI_MODELS_URL}?${query}`, {
        'x-goog-api-key': this.identity.apiKey,
      })) as { models?: GeminiModel[]; nextPageToken?: unknown };
      for (const model of json.models ?? []) {
        const methods = Array.isArray(model.supportedGenerationMethods)
          ? model.supportedGenerationMethods
          : [];
        if (typeof model.name !== 'string') continue;
        if (!methods.includes('generateContent')) continue;
        const id = stripGeminiModelPrefix(model.name);
        if (!isGeminiChatModel(id)) continue;
        models.push({
          id,
          name: typeof model.displayName === 'string' ? model.displayName : id,
          maxInputTokens: numberOrNull(model.inputTokenLimit),
          maxOutputTokens: numberOrNull(model.outputTokenLimit),
        });
      }
      pageToken =
        typeof json.nextPageToken === 'string' ? json.nextPageToken : '';
      if (!pageToken) break;
    }
    return models;
  }
}
