import { expect, it } from 'vitest';
import type { ModelCatalog, Provider } from '../../lib/api';
import { modelChoices, preferredModelSelection } from './role-choices';

it('offers new ChatGPT models in account order without a second allowlist', () => {
  const provider = { kind: 'openai', authMode: 'codex', name: 'OpenAI', id: 'chat' } as Provider;
  const ids = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'future-chat'];
  const catalog = {
    providers: [provider],
    providerModels: {
      chat: {
        providerId: 'chat',
        models: [...ids, 'whisper-1'].map((id) => ({
          id,
          inputModalities: ['text'],
          known: false,
        })),
      },
    },
  } as unknown as ModelCatalog;
  expect(modelChoices('conversation', catalog, [provider]).map((m) => m.value)).toEqual(
    ids.map((id) => `chat:${id}`),
  );
  expect(preferredModelSelection('conversation', catalog, [provider])?.modelId).toBe(
    'gpt-6.3-astra',
  );
});
