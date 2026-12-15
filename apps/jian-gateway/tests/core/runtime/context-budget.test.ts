import { expect, it, vi } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type { ChatMessage, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import { ContextBudgetError, fitAgentContext } from '../../../src/core/runtime/context-budget.js';

const instructions: ChatMessage[] = [
  { role: 'system', content: 'You are Ada. Keep the owner’s decisions.' },
];
const current: ChatMessage[] = [{ role: 'user', content: 'Use the current draft.' }];
const old: ChatMessage[] = [{ role: 'user', content: 'Old background. '.repeat(250) }];
const recent: ChatMessage[] = [
  { role: 'user', content: 'Use blue.' },
  { role: 'assistant', content: 'I will use blue.' },
];
const toolCall: ChatMessage = {
  role: 'assistant',
  content: [{ type: 'tool-call', toolCallId: 'shared-call', toolName: 'read', input: {} }],
};
const toolResult: ChatMessage = {
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'shared-call', toolName: 'read', output: 'A' }],
};
const fitFixture = (history: ChatMessage[][], window = 450, newMessages = current) =>
  fitAgentContext({
    instructions,
    history,
    current: newMessages,
    tools: [],
    limits: { contextWindow: window },
    requestedOutputTokens: 64,
  });

it('keeps owner instructions and latest decisions while dropping the oldest whole history', () => {
  expect(fitFixture([old, recent])).toEqual({
    messages: [...instructions, ...recent, ...current],
    maxOutputTokens: 64,
    droppedHistoryRuns: 1,
  });
});

it('keeps a cross-run tool exchange together or drops both halves', () => {
  const history = [[...old, toolCall], [toolResult], recent];
  expect(fitFixture(history, 2_000).messages).toContain(toolResult);
  expect(fitFixture(history).messages).toEqual([...instructions, ...recent, ...current]);
  expect(fitFixture([[toolCall]], 450, [toolResult]).messages).toEqual([
    ...instructions,
    toolCall,
    toolResult,
  ]);
});

it('keeps an attached photo in the model input without charging its base64 as prompt text', () => {
  const photo: ChatMessage = {
    role: 'user',
    content: [
      { type: 'image', mediaType: 'image/jpeg', data: Buffer.alloc(512 * 1024).toString('base64') },
    ],
  };
  expect(fitFixture([recent], 32_000, [photo]).messages).toEqual([
    ...instructions,
    ...recent,
    photo,
  ]);
  expect(() => fitFixture([], 450, [photo])).toThrow(ContextBudgetError);
});

it('rejects the request before inference if the required latest file cannot fit', () => {
  expect(() =>
    fitFixture([], 450, [
      {
        role: 'user',
        content: [
          {
            type: 'file',
            mediaType: 'text/plain',
            filename: 'notes.txt',
            data: 'YQ=='.repeat(1_000),
          },
        ],
      },
    ]),
  ).toThrow(ContextBudgetError);
});

it('does not send a second inference when a tool result makes the active step overflow', async () => {
  const stream = vi.fn<ProviderModelGateway['stream']>(async function* () {
    yield {
      type: 'tool-call',
      toolCallId: 'delegate',
      toolName: 'text_length',
      input: { text: 'large argument'.repeat(1_000) },
    };
    yield { type: 'finish', reason: 'tool-calls' };
  });
  const runtime = new AgentRuntime(
    new CompleteChat({
      providerModelGateway: { listModels: async () => [], complete: vi.fn(), stream },
    }),
  );
  const turn = runtime.run(
    {
      tenantId: 'fixture',
      provider: 'openai',
      modelId: 'fixture',
      messages: [...instructions, ...current],
      maxOutputTokens: 64,
    },
    ['text_length'],
    false,
    { limits: { contextWindow: 450 }, historyRunLengths: [] },
  );
  await expect(async () => {
    for await (const _event of turn) {
      /* Drain the provider stream. */
    }
  }).rejects.toThrow(ContextBudgetError);
  expect(stream).toHaveBeenCalledTimes(1);
});
