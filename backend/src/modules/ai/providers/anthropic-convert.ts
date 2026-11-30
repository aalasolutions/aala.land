import {
  REFUSAL_FINISH_REASON,
  type AiHistoryMessage,
  type ChatCompletion,
  type ToolCall,
  type ToolDefinition,
} from '../ai-types';

// Messages API shapes, only the fields this adapter sends or reads.
export type AnthropicBlock =
  | { type: 'text'; text: string }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicBlock[];
}

export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: ToolDefinition['function']['parameters'];
  strict?: boolean;
}

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  system?: string;
  messages: AnthropicMessage[];
  tools?: AnthropicTool[];
  tool_choice?: { type: 'auto' } | { type: 'none' };
}

const parseArguments = (raw: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

export function toAnthropicTools(tools: ToolDefinition[]): AnthropicTool[] {
  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  }));
}

function blocksOf(message: AiHistoryMessage): AnthropicBlock[] {
  if (message.role === 'tool') {
    return [
      {
        type: 'tool_result',
        tool_use_id: message.tool_call_id ?? '',
        content: message.content ?? '',
      },
    ];
  }
  const blocks: AnthropicBlock[] = [];
  if (message.content?.trim()) {
    blocks.push({ type: 'text', text: message.content });
  }
  for (const call of message.tool_calls ?? []) {
    blocks.push({
      type: 'tool_use',
      id: call.id,
      name: call.function.name,
      input: parseArguments(call.function.arguments),
    });
  }
  return blocks;
}

const OPENING_USER_TEXT = '(conversation continues)';

// System lines become the system field; tool results ride in user turns; same-role neighbors merge.
export function toAnthropicMessages(history: AiHistoryMessage[]): {
  system: string;
  messages: AnthropicMessage[];
} {
  const system: string[] = [];
  const messages: AnthropicMessage[] = [];
  for (const message of history) {
    if (message.role === 'system') {
      if (message.content?.trim()) system.push(message.content);
      continue;
    }
    const blocks = blocksOf(message);
    if (blocks.length === 0) continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const last = messages[messages.length - 1];
    if (last?.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  }
  // The Messages API requires the first turn to be a user turn.
  if (messages[0]?.role === 'assistant') {
    messages.unshift({
      role: 'user',
      content: [{ type: 'text', text: OPENING_USER_TEXT }],
    });
  }
  return { system: system.join('\n\n'), messages };
}

export function toAnthropicRequest(
  input: {
    messages: AiHistoryMessage[];
    tools: ToolDefinition[];
    allowTools: boolean;
    forceTool?: string;
  },
  model: string,
  maxTokens: number,
): AnthropicRequest {
  const { system, messages } = toAnthropicMessages(input.messages);
  const request: AnthropicRequest = { model, max_tokens: maxTokens, messages };
  if (system) request.system = system;
  if (input.tools.length > 0) {
    request.tools = toAnthropicTools(input.tools);
    if (!input.allowTools) request.tool_choice = { type: 'none' };
    else if (input.forceTool) forceByInstruction(request, input.forceTool);
  }
  return request;
}

// Some models reject a forced tool_choice, so auto plus a strict tool and an explicit instruction stand in.
function forceByInstruction(request: AnthropicRequest, name: string): void {
  request.tool_choice = { type: 'auto' };
  request.tools = request.tools?.map((tool) =>
    tool.name === name
      ? {
          ...tool,
          input_schema: { ...tool.input_schema, additionalProperties: false },
          strict: true,
        }
      : tool,
  );
  const instruction: AnthropicBlock = {
    type: 'text',
    text: `Call the ${name} tool now. Reply only with that tool call.`,
  };
  const last = request.messages[request.messages.length - 1];
  if (last?.role === 'user') last.content.push(instruction);
  else request.messages.push({ role: 'user', content: [instruction] });
}

interface AnthropicResponse {
  content?: {
    type?: string;
    text?: unknown;
    thinking?: unknown;
    id?: unknown;
    name?: unknown;
    input?: unknown;
  }[];
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number };
}

const STOP_REASONS: Record<string, string> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  tool_use: 'tool_calls',
  refusal: REFUSAL_FINISH_REASON,
};

export function fromAnthropicResponse(json: unknown): ChatCompletion {
  const response = (json ?? {}) as AnthropicResponse;
  const text: string[] = [];
  const thinking: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of response.content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') {
      text.push(block.text);
    } else if (
      block.type === 'thinking' &&
      typeof block.thinking === 'string'
    ) {
      thinking.push(block.thinking);
    } else if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  const stop = response.stop_reason ?? null;
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: text.length ? text.join('') : null,
          ...(toolCalls.length && { tool_calls: toolCalls }),
          ...(thinking.length && { reasoning: thinking.join('\n') }),
        },
        finish_reason: stop ? (STOP_REASONS[stop] ?? stop) : null,
      },
    ],
    usage: {
      prompt_tokens: response.usage?.input_tokens,
      completion_tokens: response.usage?.output_tokens,
    },
  };
}
