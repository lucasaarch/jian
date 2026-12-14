import { afterEach, expect, it, vi } from 'vitest';
import type { ChatMessage, LlmEvent } from '../../../src/core/llm/ports.js';
import { memoryTools } from '../../../src/core/memories/memory-tools.js';
import { claudeCatalog, claudeResponse, modelGatewayFixture } from './provider-fixture.js';

afterEach(() => vi.unstubAllGlobals());

const command = {
  provider: 'anthropic',
  modelId: 'claude-sonnet-4-6',
  tenantId: 'demo',
  tools: [
    { name: 'call_mcp_tool', inputSchema: { type: 'object' }, description: 'Call an MCP tool.' },
  ],
} as const;
const deferred = [
  { name: 'mcp_drive_find', inputSchema: { type: 'object' }, description: 'Find a file.' },
];
const user: ChatMessage = { role: 'user', content: 'Find my notes.' };

async function collect(stream: AsyncIterable<LlmEvent>) {
  const events: LlmEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function claudeSearchResponse() {
  const usage = { input_tokens: 30, output_tokens: 0 };
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_search',
        type: 'message',
        role: 'assistant',
        model: command.modelId,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'server_tool_use',
        id: 'srvtoolu_search',
        name: 'tool_search_tool_bm25',
        input: {},
      },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"query":"find notes"}' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'tool_search_tool_result',
        tool_use_id: 'srvtoolu_search',
        content: {
          type: 'tool_search_tool_search_result',
          tool_references: [{ type: 'tool_reference', tool_name: 'mcp_drive_find' }],
        },
      },
    },
    { type: 'content_block_stop', index: 1 },
    {
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'tool_use', id: 'toolu_find', name: 'mcp_drive_find', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 2,
      delta: { type: 'input_json_delta', partial_json: '{"query":"notes"}' },
    },
    { type: 'content_block_stop', index: 2 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 10 },
    },
    { type: 'message_stop' },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

it('sends Claude native deferred tools and preserves search blocks around a gateway-executed call', async () => {
  const payloads: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('models.dev')) return claudeCatalog({});
    payloads.push(JSON.parse(String(init?.body)));
    return payloads.length === 1 ? claudeSearchResponse() : claudeResponse();
  });
  const gateway = modelGatewayFixture('anthropic', 'api');
  const session = await gateway.nativeToolDiscovery(command);
  expect(session).toBeDefined();
  if (!session) return;

  const first = await collect(
    session.stream({ ...command, tools: [...command.tools], messages: [user] }, deferred),
  );
  expect(first.filter(({ type }) => type.startsWith('tool-'))).toEqual([
    {
      type: 'tool-call',
      toolCallId: 'toolu_find',
      toolName: 'mcp_drive_find',
      input: { query: 'notes' },
    },
  ]);
  expect(payloads[0]).toMatchObject({
    tools: [
      { name: 'call_mcp_tool' },
      { name: 'mcp_drive_find', defer_loading: true },
      { name: 'tool_search_tool_bm25', type: 'tool_search_tool_bm25_20251119' },
    ],
  });

  const messages: ChatMessage[] = [
    user,
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'toolu_find',
          toolName: 'call_mcp_tool',
          input: { id: 'drive:find', arguments: { query: 'notes' } },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'toolu_find',
          toolName: 'call_mcp_tool',
          output: { title: 'Notes' },
        },
      ],
    },
  ];
  expect(
    await collect(session.stream({ ...command, tools: [...command.tools], messages }, deferred)),
  ).toContainEqual({ type: 'finish', reason: 'stop' });
  expect(payloads[1]).toMatchObject({
    messages: [
      { role: 'user' },
      {
        role: 'assistant',
        content: [
          {
            type: 'server_tool_use',
            id: 'srvtoolu_search',
            name: 'tool_search_tool_bm25',
            input: { query: 'find notes' },
          },
          {
            type: 'tool_search_tool_result',
            tool_use_id: 'srvtoolu_search',
            content: { tool_references: [{ type: 'tool_reference', tool_name: 'mcp_drive_find' }] },
          },
          { type: 'tool_use', id: 'toolu_find', name: 'mcp_drive_find', input: { query: 'notes' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_find' }] },
    ],
  });
});

it.each(['anthropic', 'openai'] as const)(
  'retains portable discovery after %s explicitly rejects native tool search',
  async (provider) => {
    const payloads: Array<{ tools: unknown[] }> = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('models.dev')) return claudeCatalog({});
      payloads.push(JSON.parse(String(init?.body)));
      if (payloads.length === 1)
        return Response.json(
          {
            ...(provider === 'anthropic' && { type: 'error' }),
            error: {
              type: 'invalid_request_error',
              message: 'tool_search is not supported on this model',
            },
          },
          { status: 400 },
        );
      return provider === 'anthropic' ? claudeResponse() : openAiSearchResponse(false);
    });
    const selection = {
      ...command,
      provider,
      modelId: provider === 'anthropic' ? command.modelId : 'gpt-5.4',
    };
    const gateway = modelGatewayFixture(provider, 'api');
    const session = await gateway.nativeToolDiscovery(selection);
    expect(session).toBeDefined();
    if (!session) return;
    const input = { ...selection, tools: [...command.tools], messages: [user] };
    expect(await collect(session.stream(input, deferred))).toContainEqual({
      type: 'finish',
      reason: 'stop',
    });
    expect(await collect(session.stream(input, deferred))).toContainEqual({
      type: 'finish',
      reason: 'stop',
    });
    expect(payloads.slice(1).map(({ tools }) => tools)).toEqual([
      [expect.objectContaining({ name: 'call_mcp_tool' })],
      [expect.objectContaining({ name: 'call_mcp_tool' })],
    ]);
  },
);

it('keeps native discovery off for Claude subscriptions and unknown model IDs', async () => {
  expect(
    await modelGatewayFixture('anthropic', 'subscription').nativeToolDiscovery(command),
  ).toBeUndefined();
  expect(
    await modelGatewayFixture('anthropic', 'api').nativeToolDiscovery({
      ...command,
      modelId: 'claude-sonnet-4-0',
    }),
  ).toBeUndefined();
});

function openAiSearchResponse(withSearch: boolean) {
  const searchCall = {
    type: 'tool_search_call',
    id: 'ts_call',
    execution: 'server',
    call_id: null,
    status: 'completed',
    arguments: { paths: ['mcp_drive_find'] },
  };
  const searchResult = {
    type: 'tool_search_output',
    id: 'ts_output',
    execution: 'server',
    call_id: null,
    status: 'completed',
    tools: [
      {
        type: 'function',
        name: 'mcp_drive_find',
        description: 'Find a file.',
        parameters: { type: 'object' },
        defer_loading: true,
      },
    ],
  };
  const functionCall = {
    type: 'function_call',
    id: 'fc_find',
    call_id: 'call_find',
    name: 'mcp_drive_find',
    arguments: '{"query":"notes"}',
    status: 'completed',
  };
  const events: unknown[] = [
    {
      type: 'response.created',
      response: { id: 'resp_test', created_at: 1, model: 'gpt-5.4' },
    },
  ];
  if (withSearch) {
    for (const [index, item] of [searchCall, searchResult, functionCall].entries()) {
      events.push(
        {
          type: 'response.output_item.added',
          output_index: index,
          item: { ...item, status: 'in_progress' },
        },
        { type: 'response.output_item.done', output_index: index, item },
      );
    }
  } else {
    const message = { type: 'message', id: 'msg_result' };
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: message },
      {
        type: 'response.output_text.delta',
        item_id: 'msg_result',
        output_index: 0,
        delta: 'Done.',
      },
      { type: 'response.output_item.done', output_index: 0, item: message },
    );
  }
  events.push({
    type: 'response.completed',
    response: { usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
  });
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

it('replays OpenAI hosted tool search and gateway call results without stored responses', async () => {
  const payloads: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('models.dev')) return Response.json({});
    expect(String(url)).toMatch(/\/v1\/responses$/);
    payloads.push(JSON.parse(String(init?.body)));
    return openAiSearchResponse(payloads.length === 1);
  });
  const openAi = {
    ...command,
    provider: 'openai' as const,
    modelId: 'gpt-5.4',
    tools: [...command.tools],
  };
  const session = await modelGatewayFixture('openai', 'api').nativeToolDiscovery(openAi);
  expect(session).toBeDefined();
  if (!session) return;
  expect(
    (await collect(session.stream({ ...openAi, messages: [user] }, deferred))).filter(({ type }) =>
      type.startsWith('tool-'),
    ),
  ).toEqual([
    {
      type: 'tool-call',
      toolCallId: 'call_find',
      toolName: 'mcp_drive_find',
      input: { query: 'notes' },
    },
  ]);
  expect(payloads[0]).toMatchObject({
    store: false,
    tools: [
      { type: 'function', name: 'call_mcp_tool' },
      { type: 'function', name: 'mcp_drive_find', defer_loading: true },
      { type: 'tool_search', execution: 'server' },
    ],
  });

  const messages: ChatMessage[] = [
    user,
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call_find',
          toolName: 'call_mcp_tool',
          input: { id: 'drive:find', arguments: { query: 'notes' } },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call_find',
          toolName: 'call_mcp_tool',
          output: { title: 'Notes' },
        },
      ],
    },
  ];
  expect(await collect(session.stream({ ...openAi, messages }, deferred))).toContainEqual({
    type: 'finish',
    reason: 'stop',
  });
  expect(payloads[1]).toMatchObject({
    store: false,
    input: [
      { role: 'user' },
      { type: 'tool_search_call', execution: 'server', id: 'ts_call', call_id: null },
      {
        type: 'tool_search_output',
        execution: 'server',
        id: 'ts_output',
        call_id: null,
        tools: [{ name: 'mcp_drive_find' }],
      },
      { type: 'function_call', name: 'mcp_drive_find', call_id: 'call_find' },
      { type: 'function_call_output', call_id: 'call_find' },
    ],
  });
});

it('streams with memory tools without a property-name compatibility warning', async () => {
  const warnings = vi.fn();
  vi.stubGlobal('AI_SDK_LOG_WARNINGS', warnings);
  vi.stubGlobal('fetch', async (url: string) =>
    String(url).includes('models.dev') ? Response.json({}) : openAiSearchResponse(false),
  );

  const gateway = modelGatewayFixture('openai', 'api');
  const events = await collect(
    gateway.stream({
      tenantId: 'demo',
      provider: 'openai',
      modelId: 'gpt-6-luna',
      messages: [user],
      tools: memoryTools,
    }),
  );

  expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
  expect(warnings).not.toHaveBeenCalledWith(
    expect.objectContaining({
      warnings: expect.arrayContaining([
        expect.objectContaining({ feature: 'JSON Schema propertyNames' }),
      ]),
    }),
  );
});

it('keeps hosted tool search off for ChatGPT subscriptions and older public models', async () => {
  const openAi = { ...command, provider: 'openai', modelId: 'gpt-5.4' } as const;
  expect(
    await modelGatewayFixture('openai', 'subscription').nativeToolDiscovery(openAi),
  ).toBeUndefined();
  expect(
    await modelGatewayFixture('openai', 'api').nativeToolDiscovery({
      ...openAi,
      modelId: 'gpt-5.3-codex',
    }),
  ).toBeUndefined();
});
