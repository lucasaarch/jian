import { jsonSchema, streamText, tool } from 'ai';
import { afterEach, expect, it, vi } from 'vitest';
import { createCodexModel, listCodexModels } from '../../../src/platform/llm/codex-model.js';
import {
  toProviderOptions,
  withTurnCapabilities,
} from '../../../src/platform/llm/model-options.js';

const claims = Buffer.from(
  JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic-account' },
  }),
).toString('base64url');
const catalogToken = `fixture.${claims}.fixture`;

afterEach(() => vi.unstubAllGlobals());

it('lists GPT-6.3 Astra from the version-gated Codex catalog', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    const version = new URL(url).searchParams.get('client_version') ?? '';
    const supportsAstra = version.localeCompare('0.177.1', 'en', { numeric: true }) >= 0;
    return Response.json({
      models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol' },
        ...(supportsAstra ? [{ slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra' }] : []),
      ],
    });
  });

  expect(await listCodexModels(catalogToken)).toContainEqual(
    expect.objectContaining({ id: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra' }),
  );
});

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
  const models = (await listCodexModels(catalogToken)).map((model) =>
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

it('keeps Codex subscription instructions on its existing wire contract', async () => {
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json(
        { error: { message: 'Fixture ends after request capture' } },
        { status: 400 },
      );
    }),
  );
  const model = createCodexModel('synthetic-token', 'gpt-6.3-astra');
  const stream = streamText({
    model,
    instructions: 'You are Ada.',
    messages: [{ role: 'user', content: 'Hello.' }],
    tools: {
      count: tool({ description: 'Count text', inputSchema: jsonSchema({ type: 'object' }) }),
    },
    providerOptions: { openai: { reasoningEffort: 'high' } },
    maxRetries: 0,
    onError: () => {},
  });
  await stream.consumeStream();
  expect(requests).toMatchObject([
    {
      model: 'gpt-6.3-astra',
      instructions: 'You are Ada.',
      stream: true,
      store: false,
      reasoning: { effort: 'high' },
      tools: [expect.objectContaining({ name: 'count' })],
      input: [expect.objectContaining({ role: 'user' })],
    },
  ]);
  expect(JSON.stringify(requests[0])).not.toMatch(
    /cache_control|prompt_cache_key|prompt_cache_options/,
  );
});
