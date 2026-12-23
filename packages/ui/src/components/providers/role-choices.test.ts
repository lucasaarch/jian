import { expect, it } from 'vitest';
import type { ModelCatalog, Provider } from '../../lib/api';
import { modelChoices, preferredModelSelection } from './role-choices';

it('offers the curated model IDs returned by the gateway in account order', () => {
  const provider = { kind: 'openai', authMode: 'codex', name: 'OpenAI', id: 'chat' } as Provider;
  const ids = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
  const catalog = {
    providers: [provider],
    providerModels: {
      chat: {
        providerId: 'chat',
        models: ids.map((id) => ({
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
