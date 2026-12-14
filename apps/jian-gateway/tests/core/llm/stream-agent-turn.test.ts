import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '../../../src/core/agents/agent.js';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type {
  LlmConversationRepository,
  StartedLlmTurn,
} from '../../../src/core/llm/conversation-ports.js';
import type { LlmEvent, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { StreamAgentTurn } from '../../../src/core/llm/stream-agent-turn.js';

import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';

const agent: Agent = {
  id: 'agent-1',
  name: 'Ada',
  role: 'developer',
  instructions: 'Keep changes small.',
  avatar: null,
  archived: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const started: StartedLlmTurn = {
  conversationId: 'conversation-1',
  runId: 'run-1',
  attemptId: 'attempt-1',
  historyRunLengths: [],
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Inspect this project.' },
        { type: 'file', mediaType: 'text/plain', filename: 'notes.txt', data: 'dGVzdA==' },
      ],
    },
  ],
};

const usage = {
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  cachedInputTokens: 2,
  costUsd: 0.0001,
};

describe('StreamAgentTurn', () => {
  it('streams and persists tool calls, tool results, and usage with the assistant turn', async () => {
    const providerEvents: LlmEvent[] = [
      { type: 'text-delta', text: 'I will inspect it.' },
      { type: 'tool-call', toolCallId: 'call-1', toolName: 'list_files', input: { path: '.' } },
      { type: 'tool-result', toolCallId: 'call-1', toolName: 'list_files', output: ['src'] },
      { type: 'usage', usage },
      { type: 'finish', reason: 'stop' },
    ];
    const completeTurn = vi.fn().mockResolvedValue(undefined);
    const failTurn = vi.fn().mockResolvedValue(undefined);
    const info = vi.fn();
    const readAgents = { find: vi.fn().mockResolvedValue(agent), list: vi.fn() };
    const providerModelGateway = {
      complete: vi.fn(),
      listModels: vi.fn(),
      stream: vi.fn(() => toAsyncIterable(providerEvents)),
    };
    const completeChat = new CompleteChat({
      providerModelGateway: providerModelGateway as unknown as ProviderModelGateway,
    });
    const conversationRepository = {
      startTurn: vi.fn().mockResolvedValue(started),
      completeTurn,
      failTurn,
    };
    const useCase = new StreamAgentTurn({
      gatewayDefaults: {
        async conversationModel() {
          throw new Error('No model default configured for this fixture.');
        },
      },
      generateConversationTitle: { saveInitial: async () => {} },
      logger: { info },
      readAgents,
      completeChat,
      agentRuntime: new AgentRuntime(completeChat),
      conversationRepository: conversationRepository as unknown as LlmConversationRepository,
    });

    const turn = await useCase.start({
      tenantId: 'tenant-1',
      agentId: agent.id,
      provider: 'openai',
      modelId: 'gpt-example',
      reasoningEffort: 'high',
      fast: true,
      messages: started.messages,
    });
    const events = [];
    for await (const event of turn.events) events.push(event);

    expect(turn.conversationId).toBe(started.conversationId);
    expect(info).toHaveBeenCalledWith(
      'Chat turn timing',
      expect.objectContaining({
        conversationId: started.conversationId,
        runId: started.runId,
        status: 'completed',
        openTurnMs: expect.any(Number),
        prepareRuntimeMs: expect.any(Number),
        firstTextMs: expect.any(Number),
        inferenceMs: expect.any(Number),
        finalSaveMs: expect.any(Number),
        inferenceCalls: 1,
      }),
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain('Inspect this project.');
    expect(events).toEqual([
      { type: 'conversation', conversationId: started.conversationId },
      ...providerEvents.slice(0, 3),
      {
        type: 'usage',
        usage: { ...usage, inferenceCalls: 1, contextInputTokens: usage.inputTokens },
      },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(providerModelGateway.stream).toHaveBeenCalledWith(
      expect.objectContaining({
        reasoningEffort: 'high',
        fast: true,
        messages: [
          {
            role: 'system',
            content: expect.stringContaining(
              'Additional instructions from the owner:\nKeep changes small.',
            ),
          },
          ...started.messages,
        ],
      }),
    );
    expect(completeTurn).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      agentId: agent.id,
      conversationId: started.conversationId,
      runId: started.runId,
      attemptId: started.attemptId,
      generatedMessages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'I will inspect it.' },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'list_files',
              input: { path: '.' },
            },
            { type: 'tool-result', toolCallId: 'call-1', toolName: 'list_files', output: ['src'] },
          ],
        },
      ],
      output: 'I will inspect it.',
      usage: { ...usage, inferenceCalls: 1, contextInputTokens: usage.inputTokens },
    });
    expect(failTurn).not.toHaveBeenCalled();
  });

  it('completes long tool-using turns and persists the final answer', async () => {
    const entries = Array.from({ length: 13 }, (_, index) => 'a'.repeat(index + 1));
    const provider: ProviderModelGateway = {
      complete: vi.fn(),
      listModels: vi.fn(),
      async *stream({ messages }) {
        const processed = messages.filter(({ role }) => role === 'tool').length;
        const text = entries[processed];
        if (text) {
          yield {
            type: 'tool-call',
            toolName: 'text_length',
            toolCallId: `entry-${processed + 1}`,
            input: { text },
          };
          yield { type: 'finish', reason: 'tool-calls' };
          return;
        }
        yield { type: 'text-delta', text: 'Counted all entries.' };
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const completeChat = new CompleteChat({ providerModelGateway: provider });
    const completeTurn = vi.fn();
    const useCase = new StreamAgentTurn({
      gatewayDefaults: {
        async conversationModel() {
          throw new Error('No model default configured for this fixture.');
        },
      },
      generateConversationTitle: { saveInitial: async () => {} },
      readAgents: { find: vi.fn().mockResolvedValue(agent), list: vi.fn() },
      completeChat,
      agentRuntime: new AgentRuntime(completeChat),
      conversationRepository: {
        startTurn: vi.fn().mockResolvedValue(started),
        completeTurn,
        failTurn: vi.fn(),
      } as unknown as LlmConversationRepository,
    });
    const turn = await useCase.start({
      tenantId: 'tenant-1',
      agentId: agent.id,
      provider: 'openai',
      modelId: 'fixture',
      messages: started.messages,
      runtimeTools: ['text_length'],
    });
    const events = [];
    for await (const event of turn.events) events.push(event);

    expect(events.filter(({ type }) => type === 'tool-result')).toEqual(
      entries.map((text, index) => ({
        type: 'tool-result',
        toolName: 'text_length',
        toolCallId: `entry-${index + 1}`,
        output: { characters: text.length },
        isError: false,
      })),
    );
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
    expect(completeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ output: 'Counted all entries.' }),
    );
  });

  it('keeps usage from a completed model step when the next step fails', async () => {
    const failTurn = vi.fn();
    const provider: ProviderModelGateway = {
      complete: vi.fn(),
      listModels: vi.fn(),
      async *stream(request) {
        if (request.messages.at(-1)?.role === 'tool') throw new Error('Next step unavailable');
        yield {
          type: 'tool-call',
          toolName: 'text_length',
          toolCallId: 'step-one',
          input: { text: 'Ada' },
        };
        yield { type: 'usage', usage };
        yield { type: 'finish', reason: 'tool-calls' };
      },
    };
    const completeChat = new CompleteChat({ providerModelGateway: provider });
    const useCase = new StreamAgentTurn({
      gatewayDefaults: {
        async conversationModel() {
          throw new Error('No model default configured for this fixture.');
        },
      },
      generateConversationTitle: { saveInitial: async () => {} },
      readAgents: { find: vi.fn().mockResolvedValue(agent), list: vi.fn() },
      completeChat,
      agentRuntime: new AgentRuntime(completeChat),
      conversationRepository: {
        startTurn: vi.fn().mockResolvedValue(started),
        completeTurn: vi.fn(),
        failTurn,
      } as unknown as LlmConversationRepository,
    });
    const turn = await useCase.start({
      tenantId: 'tenant-1',
      agentId: agent.id,
      provider: 'openai',
      modelId: 'fixture',
      messages: started.messages,
      runtimeTools: ['text_length'],
    });
    await expect(async () => {
      for await (const _event of turn.events) {
        /* Drain the provider. */
      }
    }).rejects.toThrow('Next step unavailable');
    expect(failTurn).toHaveBeenCalledWith(
      'tenant-1',
      'run-1',
      'attempt-1',
      'The model request failed.',
      'failed',
      expect.objectContaining({ inputTokens: 10, outputTokens: 5, inferenceCalls: 1 }),
    );
  });

  it('marks the run interrupted when the provider stream is aborted', async () => {
    const abortController = new AbortController();
    const failTurn = vi.fn().mockResolvedValue(undefined);
    const readAgents = { find: vi.fn().mockResolvedValue(agent), list: vi.fn() };
    const providerModelGateway = {
      complete: vi.fn(),
      listModels: vi.fn(),
      stream: vi.fn(() => failingIterable()),
    };
    const completeChat = new CompleteChat({
      providerModelGateway: providerModelGateway as unknown as ProviderModelGateway,
    });
    const conversationRepository = {
      startTurn: vi.fn().mockResolvedValue(started),
      completeTurn: vi.fn(),
      failTurn,
    };
    const useCase = new StreamAgentTurn({
      gatewayDefaults: {
        async conversationModel() {
          throw new Error('No model default configured for this fixture.');
        },
      },
      generateConversationTitle: { saveInitial: async () => {} },
      readAgents,
      completeChat,
      agentRuntime: new AgentRuntime(completeChat),
      conversationRepository: conversationRepository as unknown as LlmConversationRepository,
    });
    const turn = await useCase.start({
      tenantId: 'tenant-1',
      agentId: agent.id,
      provider: 'openai',
      modelId: 'gpt-example',
      messages: started.messages,
      abortSignal: abortController.signal,
    });

    const events = turn.events[Symbol.asyncIterator]();
    await events.next();
    abortController.abort();
    await events.return?.();
    expect(failTurn).toHaveBeenCalledWith(
      'tenant-1',
      'run-1',
      'attempt-1',
      'The model request was interrupted.',
      'interrupted',
    );
  });
});

async function* toAsyncIterable(events: LlmEvent[]): AsyncIterable<LlmEvent> {
  yield* events;
}

async function* failingIterable(): AsyncIterable<LlmEvent> {
  yield { type: 'text-delta', text: '' };
  throw new Error('stream aborted');
}
