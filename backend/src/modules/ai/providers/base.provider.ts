import { Logger } from '@nestjs/common';
import { envInt } from '@shared/utils/env.util';
import type { ChatCompletion, ChatMessage, ToolDefinition } from '../ai-types';
import {
  AiCallTrace,
  AiCheckOutcome,
  AiModelOption,
  AiProvider,
  AiProviderError,
  ByokProviderName,
  CallLimits,
  CompletionRequest,
  reasoningText,
} from '../ai-provider';
import {
  classifyProviderError,
  errorCode,
  mentionsTools,
  parseErrorBody,
  retryHintMs,
} from '../ai-errors';

export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([
  429, 500, 502, 503, 504, 529,
]);

const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
]);

// Longest wait a provider's retry header or body hint may ask for; a longer one ends the retries.
export const RETRY_HINT_CAP_MS = 20000;

// A reasoning model can take well over 10s to produce one tool call.
export const CHECK_TIMEOUT_MS = 30000;

// A hosted-key call that has not answered in a minute is treated as failed so the fallback can go out.
export const BYOK_REQUEST_TIMEOUT_MS = 60000;

// A model list is a plain GET and answers quickly.
export const MODEL_LIST_TIMEOUT_MS = 10000;

export const CHECK_TOOL = 'confirm_connection';

const CHECK_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: CHECK_TOOL,
      description: 'Confirms that the connection works.',
      parameters: {
        type: 'object',
        properties: {
          word: { type: 'string', description: 'The word to confirm.' },
        },
        required: ['word'],
      },
    },
  },
];

const CHECK_REQUEST: CompletionRequest = {
  messages: [
    { role: 'system', content: 'This is a connection check.' },
    {
      role: 'user',
      content: `Call ${CHECK_TOOL} with the word "ready".`,
    },
  ],
  tools: CHECK_TOOLS,
  allowTools: true,
  nudged: false,
  forceTool: CHECK_TOOL,
};

export interface ProviderIdentity {
  companyId: string;
  apiKey: string;
  model: string;
  keyCiphertext: string | null;
}

export const MODEL_PAGE_SIZE = 1000;

export const MAX_MODEL_PAGES = 10;

export const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;

type ErrorCause = { code?: string; message?: string };

export const errorCause = (err: unknown): ErrorCause | undefined =>
  typeof err === 'object' && err !== null && 'cause' in err
    ? (err.cause as ErrorCause | undefined)
    : undefined;

// Shared transport: fetch, timeout, retry and error handling for every provider, hosted or BYOK.
export abstract class BaseAiProvider implements AiProvider {
  protected readonly logger = new Logger('AiProvider');
  abstract readonly kind: 'hosted' | ByokProviderName;
  abstract readonly byok: boolean;
  readonly warnings: readonly string[] = [];
  protected readonly reasoningFields: readonly string[] = [
    'reasoning_content',
    'reasoning',
  ];

  constructor(protected readonly identity: ProviderIdentity) {}

  get companyId(): string {
    return this.identity.companyId;
  }

  get model(): string {
    return this.identity.model;
  }

  get keyCiphertext(): string | null {
    return this.identity.keyCiphertext;
  }

  get label(): string {
    return this.kind;
  }

  isConfigured(): boolean {
    return !!this.identity.apiKey && !!this.identity.model;
  }

  protected abstract completionUrl(): string;
  protected abstract headers(): Record<string, string>;
  protected abstract buildBody(
    request: CompletionRequest,
  ): Record<string, unknown>;
  abstract listModels(): Promise<AiModelOption[]>;

  protected parseCompletion(json: unknown): ChatCompletion {
    return json as ChatCompletion;
  }

  reasoningText(message: ChatMessage): string | null {
    return reasoningText({ reasoningFields: this.reasoningFields }, message);
  }

  toolCallTextPattern(): RegExp | null {
    return null;
  }

  async complete(
    request: CompletionRequest,
    trace: AiCallTrace,
    deadline: number,
    limits: CallLimits = {},
  ): Promise<ChatCompletion | null> {
    if (!this.isConfigured()) {
      this.logger.error(
        `AI provider is not configured (${this.label}): host, key and model are all required`,
      );
      return null;
    }

    const timeout =
      limits.timeoutMs ??
      (this.byok
        ? BYOK_REQUEST_TIMEOUT_MS
        : envInt('AI_REQUEST_TIMEOUT_MS', 300000, 1));
    // Zero means a single attempt, a legitimate setting.
    const maxRetries = limits.maxRetries ?? envInt('AI_MAX_RETRIES', 2, 0);
    const payload = JSON.stringify(this.buildBody(request));

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        trace.result = 'out_of_time';
        return null;
      }
      const attemptMs = Math.min(timeout, remaining);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), attemptMs);
      trace.attempts = attempt + 1;

      try {
        const res = await fetch(this.completionUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...this.headers() },
          body: payload,
          signal: controller.signal,
        });

        if (!res.ok) {
          trace.result = 'http_error';
          trace.httpStatus = res.status;
          const rawText = await res.text();
          const errorBody = parseErrorBody(rawText);
          const failure = this.recordHttpError(
            res.status,
            res.statusText,
            rawText,
            errorBody,
            trace,
          );
          const left = deadline - Date.now();
          if (
            !failure &&
            TRANSIENT_HTTP_STATUSES.has(res.status) &&
            attempt < maxRetries &&
            left > 0
          ) {
            const retryAfterS = Number(res.headers?.get?.('retry-after'));
            let delayMs: number;
            if (Number.isFinite(retryAfterS) && retryAfterS > 0) {
              const headerMs = retryAfterS * 1000;
              if (headerMs > RETRY_HINT_CAP_MS || headerMs > left) {
                this.logger.warn(
                  `LLM call to ${this.label} asked to retry in ${headerMs}ms, beyond the ${Math.min(RETRY_HINT_CAP_MS, left)}ms available; not retrying`,
                );
                return null;
              }
              delayMs = headerMs;
            } else {
              const hintMs = retryHintMs(errorBody);
              if (
                hintMs !== null &&
                (hintMs > RETRY_HINT_CAP_MS || hintMs > left)
              ) {
                this.logger.warn(
                  `LLM call to ${this.label} asked to retry in ${hintMs}ms, beyond the ${Math.min(RETRY_HINT_CAP_MS, left)}ms available; not retrying`,
                );
                return null;
              }
              delayMs = Math.min(hintMs ?? 500 * (attempt + 1), left);
            }
            await new Promise((r) => setTimeout(r, delayMs));
            continue;
          }
          return null;
        }

        const completion = this.parseCompletion(await res.json());
        trace.result = 'ok';
        return completion;
      } catch (err) {
        const cause = errorCause(err);
        const isTransient =
          cause?.code !== undefined && TRANSIENT_CODES.has(cause.code);
        const left = deadline - Date.now();

        if (controller.signal.aborted && this.byok) {
          this.logger.warn(
            `AI provider ${this.label} timed out after ${attemptMs}ms for company ${this.companyId}`,
          );
        }

        if (isTransient && attempt < maxRetries && left > 0) {
          const delayMs = Math.min(500 * (attempt + 1), left);
          this.logger.warn(
            `LLM call failed (attempt ${attempt + 1}/${maxRetries + 1}): ${cause.message}, retrying in ${delayMs}ms`,
          );
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    if (trace.result !== 'http_error') trace.result = 'retries_exhausted';
    return null;
  }

  // A BYOK body is the customer's account data: it is read for its error code, then dropped unlogged.
  protected recordHttpError(
    status: number,
    statusText: string,
    rawText: string,
    body: unknown,
    trace: AiCallTrace,
  ): AiCallTrace['failure'] | null {
    if (status === 400 && mentionsTools(body)) trace.toolsRejected = true;
    if (!this.byok) {
      trace.error = rawText.slice(0, 500);
      this.logger.error(
        `LLM API error ${status} ${statusText}: ${rawText.slice(0, 500)}`,
      );
      return null;
    }
    const failure = classifyProviderError(status, body);
    const code = errorCode(body);
    trace.error = `HTTP ${status} from ${this.label}`;
    if (failure) trace.failure = failure;
    if (code) trace.errorCode = code;
    this.logger.error(
      `AI provider ${this.label} returned HTTP ${status} for company ${this.companyId}${failure ? ` (${failure})` : ''}`,
    );
    return failure;
  }

  // One forced tool call proves the key, the model, tool calling and a real reply together.
  async check(): Promise<AiCheckOutcome> {
    const trace: AiCallTrace = { attempts: 0, result: 'not_configured' };
    let raw: ChatCompletion | null;
    try {
      raw = await this.complete(
        CHECK_REQUEST,
        trace,
        Date.now() + CHECK_TIMEOUT_MS,
        { timeoutMs: CHECK_TIMEOUT_MS, maxRetries: 0 },
      );
    } catch {
      return 'unreachable';
    }
    if (raw) {
      const calls = raw.choices?.[0]?.message?.tool_calls ?? [];
      return calls.some((call) => call?.function?.name === CHECK_TOOL)
        ? 'ok'
        : 'no_tools';
    }
    if (trace.failure) return trace.failure;
    if (trace.result === 'not_configured') return 'invalid_key';
    if (trace.result === 'http_error' && trace.httpStatus === 400) {
      return trace.toolsRejected ? 'no_tools' : 'rejected';
    }
    return 'unreachable';
  }

  // One GET with the model list timeout; a failure throws the classified outcome, never the body.
  protected async getJson(
    url: string,
    headers: Record<string, string>,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) {
        const body = parseErrorBody(await res.text().catch(() => ''));
        const failure = classifyProviderError(res.status, body);
        const code = errorCode(body);
        this.logger.warn(
          `AI provider ${this.label} model list returned HTTP ${res.status} for company ${this.companyId}${code ? ` (${code})` : ''}`,
        );
        throw new AiProviderError(failure ?? 'unreachable', res.status);
      }
      return (await res.json()) as unknown;
    } catch (err) {
      if (err instanceof AiProviderError) throw err;
      throw new AiProviderError('unreachable');
    } finally {
      clearTimeout(timer);
    }
  }
}
