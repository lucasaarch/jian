import type { ModelMessage, SystemModelMessage } from 'ai';
import type { ProviderKind } from '#gateway/core/providers/provider.js';

interface Prompt {
  instructions: SystemModelMessage[];
  messages: ModelMessage[];
}

const shortCache = { type: 'ephemeral', ttl: '5m' };

function mark<Message extends ModelMessage>(message: Message): Message {
  return {
    ...message,
    providerOptions: {
      ...message.providerOptions,
      anthropic: { ...message.providerOptions?.anthropic, cacheControl: shortCache },
    },
  };
}

export function prepareCacheablePrompt({
  provider,
  mode,
  instructions,
  messages,
}: Prompt & { provider: ProviderKind; mode: 'api' | 'subscription' }): Prompt {
  if (provider !== 'anthropic' || mode !== 'api') return { instructions, messages };

  const systemTail = instructions.findLastIndex(({ content }) => content.trim().length > 0);
  const messageTail = messages.findLastIndex(({ content }) => content.length > 0);
  return {
    instructions: instructions.map((message, index) =>
      index === systemTail ? mark(message) : message,
    ),
    messages: messages.map((message, index) => (index === messageTail ? mark(message) : message)),
  };
}
