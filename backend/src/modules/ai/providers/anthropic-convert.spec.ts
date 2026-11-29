import {
  fromAnthropicResponse,
  toAnthropicMessages,
  toAnthropicRequest,
  toAnthropicTools,
} from './anthropic-convert';
import type { ToolDefinition } from '../ai-types';

const TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'search_properties',
    description: 'Search units',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: [],
    },
  },
};

describe('toAnthropicTools', () => {
  it('moves the parameters schema to input_schema', () => {
    expect(toAnthropicTools([TOOL])).toEqual([
      {
        name: 'search_properties',
        description: 'Search units',
        input_schema: TOOL.function.parameters,
      },
    ]);
  });
});

describe('toAnthropicMessages', () => {
  it('lifts system lines out and turns tool calls and results into blocks', () => {
    const { system, messages } = toAnthropicMessages([
      { role: 'system', content: 'Prompt' },
      { role: 'system', content: 'Note' },
      { role: 'user', content: 'Any flats?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'search_properties', arguments: '{"city":"X"}' },
          },
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'search_properties', arguments: 'not json' },
          },
        ],
      },
      { role: 'tool', content: 'result one', tool_call_id: 'call_1' },
      { role: 'tool', content: 'result two', tool_call_id: 'call_2' },
      { role: 'user', content: 'Thanks' },
    ]);

    expect(system).toBe('Prompt\n\nNote');
    expect(messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Any flats?' }] },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'call_1',
            name: 'search_properties',
            input: { city: 'X' },
          },
          {
            type: 'tool_use',
            id: 'call_2',
            name: 'search_properties',
            input: {},
          },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'result one' },
          { type: 'tool_result', tool_use_id: 'call_2', content: 'result two' },
          { type: 'text', text: 'Thanks' },
        ],
      },
    ]);
  });

  it('drops empty text and merges neighbors with the same role', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'one' },
      { role: 'user', content: '  ' },
      { role: 'user', content: 'two' },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: 'reply' },
    ]);
    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'one' },
          { type: 'text', text: 'two' },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
    ]);
  });

  it('opens with a user turn when the history starts with the assistant', () => {
    const { messages } = toAnthropicMessages([
      { role: 'system', content: 'Prompt' },
      { role: 'assistant', content: 'Hello, how can I help?' },
      { role: 'user', content: 'Any flats?' },
    ]);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).toEqual([
      { type: 'text', text: expect.any(String) },
    ]);
    expect(messages.slice(1)).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello, how can I help?' }],
      },
      { role: 'user', content: [{ type: 'text', text: 'Any flats?' }] },
    ]);
  });

  it('adds no opening turn when the history already starts with the user', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'Any flats?' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Any flats?' }] },
    ]);
  });
});

describe('toAnthropicRequest', () => {
  const base = {
    messages: [
      { role: 'system' as const, content: 'S' },
      { role: 'user' as const, content: 'hi' },
    ],
    tools: [TOOL],
  };

  it('sends model, max_tokens and system, and no sampling settings', () => {
    const request = toAnthropicRequest(
      { ...base, allowTools: true },
      'claude-test',
      8192,
    );
    expect(request).toEqual({
      model: 'claude-test',
      max_tokens: 8192,
      system: 'S',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: toAnthropicTools([TOOL]),
    });
  });

  it('asks for a forced tool with auto, a strict tool and an instruction, and closes tools with none', () => {
    const request = toAnthropicRequest(
      { ...base, allowTools: true, forceTool: 'search_properties' },
      'm',
      1,
    );
    expect(request.tool_choice).toEqual({ type: 'auto' });
    expect(request.tools?.[0]).toMatchObject({
      name: 'search_properties',
      strict: true,
      input_schema: { additionalProperties: false, required: [] },
    });
    expect(request.messages[0].content).toEqual([
      { type: 'text', text: 'hi' },
      {
        type: 'text',
        text: 'Call the search_properties tool now. Reply only with that tool call.',
      },
    ]);
    expect(
      toAnthropicRequest({ ...base, allowTools: false }, 'm', 1).tool_choice,
    ).toEqual({ type: 'none' });
  });

  it('sends no tools field when there are no tools', () => {
    const request = toAnthropicRequest(
      { ...base, tools: [], allowTools: false },
      'm',
      1,
    );
    expect(request).not.toHaveProperty('tools');
    expect(request).not.toHaveProperty('tool_choice');
  });
});

describe('fromAnthropicResponse', () => {
  it('maps text, tool_use, thinking, stop reason and usage to the chat format', () => {
    const completion = fromAnthropicResponse({
      content: [
        { type: 'thinking', thinking: 'plan' },
        { type: 'text', text: 'Looking ' },
        { type: 'text', text: 'now' },
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'search_properties',
          input: { city: 'X' },
        },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    expect(completion).toEqual({
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'Looking now',
            tool_calls: [
              {
                id: 'toolu_1',
                type: 'function',
                function: {
                  name: 'search_properties',
                  arguments: '{"city":"X"}',
                },
              },
            ],
            reasoning: 'plan',
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  });

  it.each([
    ['end_turn', 'stop'],
    ['max_tokens', 'length'],
    ['refusal', 'refusal'],
  ])('maps stop reason %s to %s', (stop, finish) => {
    expect(
      fromAnthropicResponse({ content: [], stop_reason: stop }).choices[0]
        .finish_reason,
    ).toBe(finish);
  });

  it('returns null content for a reply with no text', () => {
    const message = fromAnthropicResponse({ content: [] }).choices[0].message;
    expect(message.content).toBeNull();
    expect(message).not.toHaveProperty('tool_calls');
  });
});
