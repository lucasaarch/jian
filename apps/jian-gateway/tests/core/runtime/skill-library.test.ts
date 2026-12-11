import { expect, it, vi } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';

it('loads the chosen tenant skill on demand without sending the library body upfront', async () => {
  const instructions = 'Use the approved report template.';
  const readSkill = vi.fn(async (tenantId: string, name: string) =>
    tenantId === 'tenant-a' && name === 'weekly-report' ? instructions : undefined,
  );
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    complete: vi.fn(),
    async *stream({ messages, tools }) {
      if (messages.at(-1)?.role === 'user') {
        expect(tools?.map(({ name }) => name)).toContain('load_skill');
        expect(JSON.stringify(messages)).not.toContain(instructions);
        yield {
          type: 'tool-call',
          toolName: 'load_skill',
          toolCallId: 'skill',
          input: { name: 'weekly-report' },
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        expect(JSON.stringify(messages.at(-1))).toContain(instructions);
        yield { type: 'text-delta', text: 'Report ready.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const runtime = new AgentRuntime(
    new CompleteChat({ providerModelGateway: provider }),
    undefined,
    {
      listSkills: async (tenantId) =>
        tenantId === 'tenant-a' ? [{ name: 'weekly-report', description: 'Draft a report.' }] : [],
      readSkill,
    },
  );
  const events = [];
  for await (const event of runtime.run({
    tenantId: 'tenant-a',
    provider: 'openai',
    modelId: 'fixture',
    messages: [{ role: 'user', content: 'Use the weekly-report skill.' }],
  }))
    events.push(event);
  expect(readSkill).toHaveBeenCalledWith('tenant-a', 'weekly-report');
  expect(events).toContainEqual({ type: 'text-delta', text: 'Report ready.' });
});
