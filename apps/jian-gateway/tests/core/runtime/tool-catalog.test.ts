import { expect, it, vi } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type {
  ChatMessage,
  LlmToolSpec,
  ProviderModelGateway,
} from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import type { RuntimeToolCatalog } from '../../../src/core/runtime/tool-catalog.js';

it('discovers schema on demand, uses the tenant catalog, and keeps the provider tool list stable', async () => {
  const scope: string[] = [];
  const received: { tools?: LlmToolSpec[]; messages: ChatMessage[] }[] = [];
  const list = vi.fn(async () => [
    {
      id: 'sample:list_issues',
      name: 'list_issues',
      description: 'List open issues',
      inputSchema: { type: 'object', properties: { repository: { type: 'string' } } },
    },
  ]);
  const invoke = vi.fn(async () => ({ output: { count: 4 } }));
  const close = vi.fn(async () => {});
  const catalog: RuntimeToolCatalog = {
    forTenant(tenantId) {
      scope.push(tenantId);
      return { list, invoke, close };
    },
  };
  const gateway: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream({ tools, messages }) {
      received.push({ tools, messages });
      if (received.length === 1) {
        expect(list).not.toHaveBeenCalled();
        yield {
          type: 'tool-call',
          toolName: 'search_mcp_tools',
          toolCallId: 's',
          input: { query: 'open issues' },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else if (received.length === 2) {
        expect(JSON.stringify(messages.at(-1))).toContain('repository');
        yield {
          type: 'tool-call',
          toolName: 'call_mcp_tool',
          toolCallId: 'c',
          input: { id: 'sample:list_issues', arguments: { repository: 'demo' } },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        expect(messages.at(-1)).toMatchObject({ content: [{ output: { count: 4 } }] });
        yield { type: 'text-delta', text: 'Four issues.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: gateway }), catalog);
  const events = [];
  for await (const event of runtime.run({
    tenantId: 'tenant-a',
    provider: 'openai',
    modelId: 'fixture',
    messages: [{ role: 'user', content: 'How many issues are open?' }],
  }))
    events.push(event);
  expect(scope).toEqual(['tenant-a']);
  expect(received.map(({ tools }) => tools?.map(({ name }) => name))).toEqual(
    Array.from({ length: 3 }, () => ['search_mcp_tools', 'call_mcp_tool']),
  );
  expect(JSON.stringify(received[0]?.tools)).not.toContain('repository');
  expect(invoke).toHaveBeenCalledWith('sample:list_issues', { repository: 'demo' });
  expect(close).toHaveBeenCalled();
  expect(events).toContainEqual({ type: 'text-delta', text: 'Four issues.' });
});

it('blocks a second call to the same MCP tool after the outcome becomes uncertain', async () => {
  const invoke = vi.fn(async () => ({
    output: { error: 'Unknown outcome.' },
    isError: true,
    uncertain: true,
  }));
  const catalog: RuntimeToolCatalog = {
    forTenant: () => ({ list: async () => [], invoke, close: async () => {} }),
  };
  let step = 0;
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream() {
      step++;
      if (step < 3) {
        yield {
          type: 'tool-call',
          toolName: 'call_mcp_tool',
          toolCallId: `effect-${step}`,
          input: { id: 'demo:update_record', arguments: {} },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        yield { type: 'text-delta', text: 'Verify the update before retrying.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: provider }), catalog);
  const events = [];
  for await (const event of runtime.run({
    tenantId: 'tenant-a',
    provider: 'openai',
    modelId: 'fixture',
    messages: [{ role: 'user', content: 'Update the record.' }],
  }))
    events.push(event);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('demo:update_record', {});
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'tool-result',
      toolCallId: 'effect-2',
      isError: true,
      output: { error: expect.stringContaining('outcome is unknown') },
    }),
  );
});

it('does not attach MCP tools to a model that declares no tool support', async () => {
  const gateway: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream({ tools }) {
      expect(tools).toBeUndefined();
      yield { type: 'text-delta', text: 'A plain answer.' };
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const forTenant = vi.fn();
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: gateway }), {
    forTenant,
  });
  const events = [];
  for await (const event of runtime.run(
    {
      tenantId: 'tenant-a',
      provider: 'openai',
      modelId: 'fixture',
      messages: [{ role: 'user', content: 'Hello' }],
    },
    [],
    false,
    { limits: { tools: false }, historyRunLengths: [] },
  ))
    events.push(event);
  expect(forTenant).not.toHaveBeenCalled();
  expect(events).toContainEqual({ type: 'text-delta', text: 'A plain answer.' });
});

it('executes a native discovery alias through the tenant catalog and persists the portable call', async () => {
  const id = 'sample:read_notes';
  const invoke = vi.fn(async () => ({ output: { data: 'Notes read.' } }));
  const catalog: RuntimeToolCatalog = {
    forTenant: () => ({
      list: async () => [
        { id, name: 'read_notes', description: 'Read notes', inputSchema: { type: 'object' } },
      ],
      invoke,
      close: async () => {},
    }),
  };
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream() {
      yield {
        type: 'tool-call',
        toolName: 'search_mcp_tools',
        toolCallId: 'search',
        input: { query: 'notes' },
      };
      yield { type: 'finish', reason: 'tool-calls' };
    },
    nativeToolDiscovery: async () => ({
      async *stream(request, deferred) {
        if (request.messages.at(-1)?.role !== 'tool')
          throw new Error('Expected a gateway tool result.');
        if (JSON.stringify(request.messages.at(-1)).includes('Notes read.')) {
          yield { type: 'text-delta', text: 'Done.' };
          yield { type: 'finish', reason: 'stop' };
        } else {
          const alias = deferred[0]?.name;
          if (!alias) throw new Error('Expected the provider alias.');
          yield {
            type: 'tool-call',
            toolName: alias,
            toolCallId: 'native-call',
            input: { folder: 'notes' },
          };
          yield { type: 'finish', reason: 'tool-calls' };
        }
      },
    }),
  };
  const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: provider }), catalog);
  const stream = runtime.run({
    tenantId: 'tenant-a',
    provider: 'anthropic',
    modelId: 'fixture',
    messages: [{ role: 'user', content: 'Read my notes.' }],
  });
  let event = await stream.next();
  while (!event.done) event = await stream.next();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(id, { folder: 'notes' });
  expect(event.value.messages).toContainEqual({
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolName: 'call_mcp_tool',
        toolCallId: 'native-call',
        input: { id, arguments: { folder: 'notes' } },
      },
    ],
  });
});
