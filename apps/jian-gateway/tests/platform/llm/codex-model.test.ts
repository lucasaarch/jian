import { afterEach, expect, it, vi } from 'vitest';
import { listCodexModels } from '../../../src/platform/llm/codex-model.js';
import {
  toProviderOptions,
  withTurnCapabilities,
} from '../../../src/platform/llm/model-options.js';

afterEach(() => vi.unstubAllGlobals());

it('offers Ultra only for a catalog entry with a usable Codex effort', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        models: [
          {
            slug: 'gpt-6.2-sol',
            multi_agent_reasoning_effort: 'xhigh',
            supported_reasoning_levels: [
              { effort: 'xhigh' },
              { effort: 'max' },
              { effort: 'ultra' },
            ],
          },
          {
            slug: 'gpt-example-max',
            supported_reasoning_levels: [
              { effort: 'high' },
              { effort: 'max' },
              { effort: 'ultra' },
            ],
          },
          { slug: 'gpt-example-low', supported_reasoning_levels: [{ effort: 'low' }] },
        ],
      }),
    ),
  );
  const claims = Buffer.from(
    JSON.stringify({
      'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic-account' },
    }),
  ).toString('base64url');

  const models = (await listCodexModels(`fixture.${claims}.fixture`)).map((model) =>
    withTurnCapabilities('openai', model),
  );
  expect(models).toMatchObject([
    {
      id: 'gpt-6.2-sol',
      reasoningEfforts: ['xhigh', 'max', 'ultra'],
      ultraReasoningEffort: 'xhigh',
    },
    {
      id: 'gpt-example-max',
      reasoningEfforts: ['high', 'max', 'ultra'],
      ultraReasoningEffort: 'max',
    },
    { id: 'gpt-example-low', reasoningEfforts: ['low'] },
  ]);
  expect(
    withTurnCapabilities('openai', {
      id: 'gpt-6.2-sol',
      reasoningEfforts: ['high', 'ultra'],
    }).reasoningEfforts,
  ).toEqual(['high']);
  expect(() => toProviderOptions('openai', 'gpt-6.2-sol', { reasoningEffort: 'ultra' })).toThrow();
});
