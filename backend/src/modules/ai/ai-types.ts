// Chat message, tool and completion shapes every provider speaks: the OpenAI chat format.
export interface ToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: string;
  content: string | null;
  tool_calls?: ToolCall[];
  // Hosts name the reasoning field differently; read only for the trace.
  reasoning?: string | null;
  reasoning_content?: string | null;
}

export interface ChatCompletion {
  choices: Array<{ message: ChatMessage; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

// The model declined to answer; its message content is null.
export const REFUSAL_FINISH_REASON = 'refusal';

export interface ToolDefinition {
  type: string;
  function: {
    name: string;
    description: string;
    parameters: {
      type: string;
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties?: boolean;
    };
  };
}

export interface AiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface AiHistoryMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: AiToolCall[];
}
