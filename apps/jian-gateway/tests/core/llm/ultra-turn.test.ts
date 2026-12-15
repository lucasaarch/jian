import { expect, it, vi } from 'vitest';
import type { ReadAgentsUseCase } from '../../../src/core/agents/read-agents.js';
import { CompleteChat, InvalidChatRequestError } from '../../../src/core/llm/complete-chat.js';
import type { LlmConversationRepository } from '../../../src/core/llm/conversation-ports.js';
import type { LlmEvent, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import {
  StreamAgentTurn,
  type StreamAgentTurnCommand,
} from '../../../src/core/llm/stream-agent-turn.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';

const command: StreamAgentTurnCommand = {
  tenantId: 'tenant-1',
  agentId: 'agent-1',
  provider: 'openai',
  accountId: 'account-1',
  modelId: 'gpt-6.2-sol',
  reasoningEffort: 'ultra',
  messages: [{ role: 'user', content: 'Compare two options.' }],
};

function turnWith(providerModelGateway: ProviderModelGateway) {
  const completeChat = new CompleteChat({ providerModelGateway });
  const completeTurn = vi.fn();
  const startTurn = vi.fn(async () => ({
    conversationId: 'conversation-1',
    runId: 'run-1',
    attemptId: 'attempt-1',
    historyRunLengths: [],
    messages: command.messages,
  }));
  const turn = new StreamAgentTurn({
    gatewayDefaults: {
      async conversationModel() {
        throw new Error('No model default configured for this fixture.');
      },
    },
    generateConversationTitle: { saveInitial: async () => {} },
    completeChat,
    agentRuntime: new AgentRuntime(completeChat),
    readAgents: {
      find: vi.fn(async () => ({
        id: command.agentId,
        name: 'Ada',
        role: null,
        instructions: '',
        avatar: null,
        archived: false,
        updatedAt: '2026-12-11',
        createdAt: '2026-12-11',
      })),
    } as unknown as ReadAgentsUseCase,
    conversationRepository: {
      startTurn,
      completeTurn,
      failTurn: vi.fn(),
    } as unknown as LlmConversationRepository,
  });
  return { turn, startTurn, completeTurn };
}

it.each([false, true])(
  'stores parallel analysis usage when a worker omits usage: %s',
  async (missingUsage) => {
    let releaseWorkers!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      releaseWorkers = resolve;
    });
    const started: string[] = [];
    const { turn, completeTurn } = turnWith({
      listModels: async () => [
        {
          id: command.modelId,
          reasoningEfforts: ['xhigh', 'max', 'ultra'],
          ultraReasoningEffort: 'xhigh',
        },
      ],
      complete: vi.fn(),
      async *stream(request) {
        expect(request).toMatchObject({
          tenantId: command.tenantId,
          accountId: command.accountId,
          modelId: command.modelId,
          reasoningEffort: 'xhigh',
        });
        const last = request.messages.at(-1);
        if (!request.tools?.length) {
          expect(last?.role).toBe('user');
          started.push(String(last?.content));
          if (started.length === 2) releaseWorkers();
          await bothStarted;
          yield { type: 'text-delta', text: `Finding for ${last?.content}` };
        } else if (last?.role !== 'tool') {
          expect(request.tools.map(({ name }) => name)).toContain('delegate_analysis');
          yield {
            type: 'tool-call',
            toolCallId: 'delegate-1',
            toolName: 'delegate_analysis',
            input: { tasks: ['Evaluate A', 'Evaluate B'] },
          };
        } else {
          expect(JSON.stringify(last.content)).toContain('Finding for Evaluate A');
          expect(JSON.stringify(last.content)).toContain('Finding for Evaluate B');
          yield { type: 'text-delta', text: 'A and B have different trade-offs.' };
        }
        if (!missingUsage || last?.content !== 'Evaluate B')
          yield {
            type: 'usage',
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              totalTokens: 15,
              cachedInputTokens: 0,
              cacheWriteInputTokens: 2,
              costUsd: 0.001,
            },
          };
        yield {
          type: 'finish',
          reason: request.tools?.length && last?.role !== 'tool' ? 'tool-calls' : 'stop',
        };
      },
    });
    const events: LlmEvent[] = [];
    for await (const event of (await turn.start(command)).events) events.push(event);

    expect(started).toEqual(['Evaluate A', 'Evaluate B']);
    expect(events.filter(({ type }) => type === 'text-delta')).toEqual([
      { type: 'text-delta', text: 'A and B have different trade-offs.' },
    ]);
    expect(events.find(({ type }) => type === 'usage')).toMatchObject({
      usage: {
        inputTokens: missingUsage ? null : 40,
        outputTokens: missingUsage ? null : 20,
        cachedInputTokens: missingUsage ? null : 0,
        cacheWriteInputTokens: missingUsage ? null : 8,
        contextInputTokens: 10,
        inferenceCalls: 4,
      },
    });
    expect(completeTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        output: 'A and B have different trade-offs.',
        usage: expect.objectContaining({ totalTokens: missingUsage ? null : 60 }),
      }),
    );
  },
);

it('rejects Ultra before creating a turn when the connected catalog does not offer it', async () => {
  const { turn, startTurn } = turnWith({
    listModels: async () => [{ id: command.modelId, reasoningEfforts: ['max'] }],
    stream: vi.fn(),
    complete: vi.fn(),
  });
  await expect(turn.start(command)).rejects.toThrow(InvalidChatRequestError);
  expect(startTurn).not.toHaveBeenCalled();
});
