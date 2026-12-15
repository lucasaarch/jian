import { expect, it } from 'vitest';
import { GenerateConversationTitle } from '../../../src/core/llm/generate-conversation-title.js';
import type { LlmEvent } from '../../../src/core/llm/ports.js';

const scope = { tenantId: 'example', agentId: 'fern', conversationId: 'garden' };

async function initialTitle(stream: () => AsyncIterable<LlmEvent>) {
  let saved: string | undefined;
  const generator = new GenerateConversationTitle({
    conversationRepository: {
      readTitleSource: async () => ({
        model: { provider: 'openai', modelId: 'example' },
        firstMessage: 'Water the garden.\nCheck the greenhouse.',
      }),
      setInitialTitle: async (_, title) => {
        saved = title;
      },
    },
    completeChat: { stream },
    logger: { warn: () => {} },
  });
  await generator.saveInitial(scope);
  return saved;
}

it('recovers a title when the provider interrupts the first stream', async () => {
  let interrupted = true;
  const title = await initialTitle(async function* () {
    if (interrupted) {
      interrupted = false;
      yield { type: 'text-delta', text: 'Incomplete' };
      throw new Error('Connection lost');
    }
    yield { type: 'text-delta', text: 'Garden maintenance' };
  });
  expect(title).toBe('Garden maintenance');
});

it('keeps a usable title from the first user message if the model never supplies one', async () => {
  expect(
    await initialTitle(async function* () {
      yield { type: 'finish', reason: 'length' };
    }),
  ).toBe('Water the garden.');
});
