import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '../../../src/core/agents/agent.js';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type {
  LlmConversationRepository,
  StartedLlmTurn,
} from '../../../src/core/llm/conversation-ports.js';
import type { LlmEvent, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { StreamAgentTurn } from '../../../src/core/llm/stream-agent-turn.js';

const agent: Agent = {
  id: 'agent-1',
  name: 'Ada',
  description: 'Builds software',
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
  messages: [{ role: 'user', content: 'Inspect this project.' }],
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
      readAgents,
      completeChat,
      conversationRepository: conversationRepository as unknown as LlmConversationRepository,
    });

    const turn = await useCase.start({
      tenantId: 'tenant-1',
      agentId: agent.id,
      provider: 'openai',
      modelId: 'gpt-example',
      messages: started.messages,
    });
    const events = [];
    for await (const event of turn.events) events.push(event);

    expect(turn.conversationId).toBe(started.conversationId);
    expect(events).toEqual([
      { type: 'conversation', conversationId: started.conversationId },
      ...providerEvents.slice(0, 4),
      { type: 'finish', reason: 'stop' },
    ]);
    expect(providerModelGateway.stream).toHaveBeenCalledWith(
      expect.objectContaining({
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
      assistantMessage: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'I will inspect it.' },
          { type: 'tool-call', toolCallId: 'call-1', toolName: 'list_files', input: { path: '.' } },
          { type: 'tool-result', toolCallId: 'call-1', toolName: 'list_files', output: ['src'] },
        ],
      },
      output: 'I will inspect it.',
      usage,
    });
    expect(failTurn).not.toHaveBeenCalled();
  });

  it('marks the run interrupted when the provider stream is aborted', async () => {
    const abortController = new AbortController();
    abortController.abort();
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
      readAgents,
      completeChat,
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

    await expect(collect(turn.events)).rejects.toThrow('stream aborted');
    expect(failTurn).toHaveBeenCalledWith(
      'tenant-1',
      'run-1',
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

async function collect(events: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
  const collected: LlmEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}
