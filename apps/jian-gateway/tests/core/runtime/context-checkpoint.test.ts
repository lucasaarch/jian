import { expect, it, vi } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type { ChatMessage, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';

const messages: ChatMessage[] = [
  { role: 'system', content: 'You are Ada.' },
  { role: 'user', content: `Use a blue cover. ${'Old briefing. '.repeat(155)}` },
  { role: 'user', content: `Print one copy. ${'Old notes. '.repeat(120)}` },
  { role: 'user', content: 'Finish the job.' },
];

it.each([true, false])(
  'accounts for one compaction attempt and keeps the turn usable when it succeeds: %s',
  async (succeeds) => {
    const requests: ChatMessage[][] = [];
    const provider: ProviderModelGateway = {
      listModels: async () => [],
      complete: vi.fn(),
      async *stream({ messages: input }) {
        requests.push(input);
        const compaction = input[0]?.content.toString().includes('checkpoint');
        if (compaction && !succeeds) throw new Error('Provider unavailable');
        yield { type: 'text-delta', text: compaction ? 'Blue cover. One copy.' : 'Understood.' };
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const runtime = new AgentRuntime(new CompleteChat({ providerModelGateway: provider }));
    const run = runtime.run(
      { tenantId: 'tenant', provider: 'openai', modelId: 'fixture', messages, maxOutputTokens: 64 },
      [],
      false,
      {
        limits: { contextWindow: 480 },
        historyRunLengths: [1, 1],
        checkpointSource: { historyComplete: true, historyRunEnds: ['old', 'newer'] },
      },
    );
    let event = await run.next();
    while (!event.done) event = await run.next();

    expect(requests).toHaveLength(2);
    expect(requests[1]?.[0]).toEqual(messages[0]);
    expect(requests[1]?.at(-1)).toEqual(messages.at(-1));
    expect(event.value.usage.inferenceCalls).toBe(2);
    if (succeeds) {
      expect(event.value.checkpoint).toEqual({
        throughMessageId: 'newer',
        text: 'Blue cover. One copy.',
      });
      expect(JSON.stringify(requests[1])).toContain('Blue cover. One copy.');
    } else {
      expect(event.value.checkpoint).toBeUndefined();
      expect(JSON.stringify(requests[1])).not.toContain('Blue cover. One copy.');
    }
  },
);
