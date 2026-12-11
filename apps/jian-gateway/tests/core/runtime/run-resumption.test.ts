import { expect, it, vi } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type { ChatMessage, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import type { RuntimeProgress } from '../../../src/core/runtime/run-progress.js';

it('recovers saved tool results and reports an uncertain call without invoking it', async () => {
  const calls = [
    {
      type: 'tool-call' as const,
      toolName: 'text_length',
      toolCallId: 'done',
      input: { text: 'Ada' },
    },
    {
      type: 'tool-call' as const,
      toolName: 'text_length',
      toolCallId: 'uncertain',
      input: { text: 'Grace' },
    },
  ];
  const journal: RuntimeProgress = {
    generated: [{ role: 'assistant', content: calls }],
    nextStep: 2,
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cachedInputTokens: 0,
      costUsd: null,
      inferenceCalls: 1,
    },
    pending: {
      calls,
      results: [
        {
          type: 'tool-result',
          toolName: 'text_length',
          toolCallId: 'done',
          output: { characters: 3 },
        },
      ],
    },
    uncertainTools: [],
  };
  const prompts: ChatMessage[][] = [];
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream({ messages }) {
      prompts.push(messages);
      if (prompts.length === 1) {
        yield {
          type: 'tool-call',
          toolCallId: 'retry',
          toolName: 'text_length',
          input: { text: 'Grace' },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        yield { type: 'text-delta', text: 'One result is confirmed.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: provider }));
  const save = vi.fn(async (_progress: RuntimeProgress) => {});
  const run = runtime.run(
    {
      tenantId: 'tenant',
      provider: 'openai',
      modelId: 'fixture',
      messages: [{ role: 'user', content: 'Count names.' }],
    },
    ['text_length'],
    false,
    undefined,
    undefined,
    { previous: journal, save },
  );
  const events = [];
  let event = await run.next();
  while (!event.done) {
    events.push(event.value);
    event = await run.next();
  }
  expect(prompts[0]?.at(-1)).toMatchObject({
    role: 'tool',
    content: [
      { toolCallId: 'done', output: { characters: 3 } },
      {
        toolCallId: 'uncertain',
        isError: true,
        output: { error: expect.stringContaining('outcome is unknown') },
      },
    ],
  });
  expect(
    events.find(
      ({ type, ...part }) =>
        type === 'tool-result' && 'toolCallId' in part && part.toolCallId === 'retry',
    ),
  ).toMatchObject({ isError: true });
  expect(event.value.usage.inferenceCalls).toBe(3);
  expect(save.mock.calls[0]?.[0]).toMatchObject({ nextStep: 2, uncertainTools: ['text_length'] });
});

it('blocks direct calls to tools declared by an interrupted MCP program', async () => {
  const id = 'demo:update_record';
  const programCall = {
    type: 'tool-call' as const,
    toolName: 'run_mcp_program',
    toolCallId: 'program',
    input: { code: 'return mcp.call("demo:update_record", {});', tools: [id] },
  };
  const previous: RuntimeProgress = {
    generated: [{ role: 'assistant', content: [programCall] }],
    nextStep: 2,
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cachedInputTokens: 0,
      costUsd: null,
      inferenceCalls: 1,
    },
    pending: { calls: [programCall], results: [] },
    uncertainTools: [],
  };
  let step = 0;
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream() {
      if (step++ === 0) {
        yield {
          type: 'tool-call',
          toolCallId: 'direct',
          toolName: 'call_mcp_tool',
          input: { id, arguments: {} },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        yield { type: 'text-delta', text: 'Verify the update before repeating it.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const invoke = vi.fn();
  const execute = vi.fn();
  const runtime = new AgentRuntime(
    new CompleteChat({ providerModelGateway: provider }),
    { forTenant: () => ({ list: async () => [], invoke, close: async () => {} }) },
    undefined,
    { execute },
  );
  const events = [];
  for await (const event of runtime.run(
    {
      tenantId: 'tenant',
      provider: 'openai',
      modelId: 'fixture',
      messages: [{ role: 'user', content: 'Apply the update.' }],
    },
    [],
    false,
    undefined,
    undefined,
    { previous, save: vi.fn() },
  ))
    events.push(event);
  expect(invoke).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'tool-result',
      toolCallId: 'direct',
      isError: true,
    }),
  );
});
