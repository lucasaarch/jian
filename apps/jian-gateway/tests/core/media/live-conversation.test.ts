import { expect, it, vi } from 'vitest';
import type { Agent } from '../../../src/core/agents/agent.js';
import { CompleteChat, InvalidChatRequestError } from '../../../src/core/llm/complete-chat.js';
import type { LlmConversationRepository } from '../../../src/core/llm/conversation-ports.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { StreamAgentTurn } from '../../../src/core/llm/stream-agent-turn.js';
import type { LiveMessageContent } from '../../../src/core/media/live-call-history.js';
import {
  LiveConversation,
  type LiveVoiceInput,
} from '../../../src/core/media/live-conversation.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';

it('runs the agent’s skill and saves successive voice requests in the same conversation', async () => {
  const tenantId = 'voice-tenant';
  const template = 'Use the three-line project report template.';
  const answer = 'The report is ready.';
  const conversationId = 'report-conversation';
  const agent: Agent = {
    id: 'report-agent',
    name: 'Mira',
    role: 'project-planner',
    instructions: '',
    avatar: null,
    archived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const readAgents = { find: async () => agent, list: async () => [agent] };
  let callsEnabled = true;
  const gatewayDefaults = {
    isLiveVoiceEnabled: async () => callsEnabled,
    conversationModel: async () =>
      ({ provider: 'google', accountId: 'chat-account', modelId: 'report-model' }) as const,
  };
  const completed: Parameters<LlmConversationRepository['completeTurn']>[0][] = [];
  const store: Pick<LlmConversationRepository, 'startTurn' | 'completeTurn' | 'failTurn'> = {
    async startTurn(command) {
      if (completed.length > 0 && command.conversationId !== conversationId) return null;
      return {
        conversationId,
        runId: `run-${completed.length}`,
        attemptId: 'fixture',
        historyRunLengths: [],
        messages: command.messages,
      };
    },
    async completeTurn(command) {
      completed.push(command);
    },
    async failTurn() {},
  };
  const model: ProviderModelGateway = {
    complete: vi.fn(),
    listModels: async () => [],
    async *stream({ messages, tools, provider }) {
      expect(provider).toBe('google');
      if (messages.at(-1)?.role === 'user') {
        expect(tools?.some(({ name }) => name === 'load_skill')).toBe(true);
        yield {
          type: 'tool-call',
          toolName: 'load_skill',
          toolCallId: 'report-skill',
          input: { name: 'report' },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        expect(JSON.stringify(messages.at(-1))).toContain(template);
        yield { type: 'text-delta', text: answer };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const completeChat = new CompleteChat({ providerModelGateway: model });
  const streamAgentTurn = new StreamAgentTurn({
    readAgents,
    gatewayDefaults,
    completeChat,
    conversationRepository: store as LlmConversationRepository,
    generateConversationTitle: { saveInitial: async () => {} },
    agentRuntime: new AgentRuntime(completeChat, undefined, {
      async listSkills(scope) {
        return scope === tenantId
          ? [{ name: 'report', description: 'Draft a project report.' }]
          : [];
      },
      async readSkill(scope, name) {
        return scope === tenantId && name === 'report' ? template : undefined;
      },
    }),
  });
  let session: LiveVoiceInput | undefined;
  const savedTranscript = vi.fn(async () => 'call-record');
  const savedSummary = vi.fn(async () => {});
  const summarized = vi.fn();
  const analyzed = vi.fn();
  const spoken = vi.fn();
  const sentToVoice = vi.fn();
  const accepted = new Set<string>();
  const saveMessage = vi.fn(async (_scope, id: string) => {
    if (accepted.has(id)) return false;
    accepted.add(id);
    return true;
  });
  const live = new LiveConversation({
    readAgents,
    readLlmConversations: { read: async () => [] },
    gatewayDefaults,
    streamAgentTurn,
    liveCallHistory: {
      open: async () => conversationId,
      saveMessage,
      save: savedTranscript,
      saveSummary: savedSummary,
    },
    completeChat: {
      async *stream(command) {
        if (Array.isArray(command.messages.at(-1)?.content)) {
          analyzed(command);
          yield { type: 'text-delta', text: 'The image shows the calendar.' };
          yield { type: 'finish', reason: 'stop' };
          return;
        }
        summarized(command);
        yield { type: 'text-delta', text: 'Mira discussed the project report.' };
        yield { type: 'finish', reason: 'stop' };
      },
    },
    logger: { warn() {} },
    liveVoiceGateway: {
      async connect(input) {
        session = input;
        return {
          audio() {},
          prepareMessage: (content) =>
            typeof content === 'string' ? () => sentToVoice(content) : undefined,
          speakResult: spoken,
        };
      },
    },
  });
  const input = {
    agentId: agent.id,
    tenantId,
    provider: 'xai' as const,
    accountId: 'voice-account',
    voiceId: 'liora',
    emit() {},
    signal: new AbortController().signal,
  };
  callsEnabled = false;
  await expect(live.connect(input)).rejects.toThrow(InvalidChatRequestError);
  expect(session).toBeUndefined();

  callsEnabled = true;
  const connection = await live.connect(input);
  expect(session?.voiceId).toBe('liora');
  expect(session?.agentName).toBe(agent.name);

  session?.emit({ type: 'transcript', role: 'user', text: 'Let’s review' });
  session?.emit({ type: 'transcript', role: 'user', text: ' the project.', append: true });
  expect(await session?.delegate('INTERNAL: Use the report skill.')).toBe(answer);
  session?.emit({ type: 'transcript', role: 'assistant', text: 'The timeline is ready.' });
  expect(await session?.delegate('Refresh the report with the same template.')).toBe(answer);
  expect(
    completed.map((turn) => [
      turn.tenantId,
      turn.agentId,
      turn.conversationId,
      turn.output,
      turn.purpose,
    ]),
  ).toEqual([
    [tenantId, agent.id, conversationId, answer, 'live-delegation'],
    [tenantId, agent.id, conversationId, answer, 'live-delegation'],
  ]);
  const scope = { tenantId, agentId: agent.id, conversationId };
  await expect(connection.message('text-id', 'Thanks, Mira.')).resolves.toEqual({
    conversationId,
    delegated: false,
  });
  await connection.message('text-id', 'Thanks, Mira.');
  expect(sentToVoice.mock.calls).toEqual([['Thanks, Mira.']]);
  const image: LiveMessageContent = [{ type: 'image', data: 'AAAA', mediaType: 'image/png' }];
  await expect(connection.message('image-id', image)).resolves.toEqual({
    conversationId,
    delegated: true,
  });
  expect(saveMessage).toHaveBeenCalledWith(scope, 'image-id', image, true);
  await expect.poll(() => spoken.mock.calls).toEqual([['The image shows the calendar.']]);
  expect(analyzed).toHaveBeenCalledWith(
    expect.objectContaining({
      modelId: 'report-model',
      messages: expect.arrayContaining([{ role: 'user', content: image }]),
    }),
  );
  const transcript =
    'Caller: Let’s review the project.\nAgent: The timeline is ready.\nCaller: Thanks, Mira.';
  await expect(Promise.all([connection.finish(), connection.finish()])).resolves.toEqual([
    { conversationId },
    { conversationId },
  ]);
  expect(savedTranscript.mock.calls).toEqual([[scope, transcript, expect.any(Number)]]);
  expect(summarized).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'google',
      modelId: 'report-model',
      messages: [
        expect.objectContaining({ role: 'system' }),
        { role: 'user', content: transcript },
      ],
    }),
  );
  await expect
    .poll(() => savedSummary.mock.calls.at(-1))
    .toEqual([scope, 'call-record', 'Mira discussed the project report.']);
});
