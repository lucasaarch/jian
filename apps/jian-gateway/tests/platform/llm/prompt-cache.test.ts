import { afterEach, expect, it, vi } from 'vitest';
import type { ChatMessage, LlmToolSpec } from '../../../src/core/llm/ports.js';
import { claudeCatalog, claudeResponse, modelGatewayFixture } from './provider-fixture.js';

afterEach(() => vi.unstubAllGlobals());

const identity: ChatMessage = { role: 'system', content: 'You are Ada. Keep answers concise.' };
const user: ChatMessage = { role: 'user', content: 'Compare the two drafts.' };
const tools: LlmToolSpec[] = ['search_drafts', 'read_draft'].map((name) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: {} },
}));

it('reuses Claude identity and tool definitions while the cache breakpoint follows the turn', async () => {
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('models.dev')) return claudeCatalog({});
      requests.push(JSON.parse(String(init?.body)));
      return claudeResponse();
    }),
  );
  const gateway = modelGatewayFixture('anthropic', 'api');
  const request = { provider: 'anthropic' as const, modelId: 'test-model', tenantId: 'demo' };
  await gateway.complete({ ...request, tools, messages: [identity, user] });
  await gateway.complete({
    ...request,
    tools: tools.toReversed(),
    messages: [
      identity,
      user,
      { role: 'assistant', content: 'The first is shorter.' },
      { role: 'user', content: 'Use it.' },
    ],
  });
  expect(requests).toHaveLength(2);
  const [first, next] = requests;
  expect(first?.system).toEqual([
    { type: 'text', text: identity.content, cache_control: { type: 'ephemeral', ttl: '5m' } },
  ]);
  expect(next?.system).toEqual(first?.system);
  expect(first?.tools).toEqual([
    expect.objectContaining({ name: 'read_draft' }),
    expect.objectContaining({ name: 'search_drafts' }),
  ]);
  expect(next?.tools).toEqual(first?.tools);
  expect(next?.messages).toMatchObject([
    { role: 'user', content: [{ text: user.content }] },
    { role: 'assistant', content: [{ text: 'The first is shorter.' }] },
    {
      role: 'user',
      content: [{ text: 'Use it.', cache_control: { type: 'ephemeral', ttl: '5m' } }],
    },
  ]);
  expect(JSON.stringify(next?.messages)).toMatch(/Use it/);
  expect(JSON.stringify(next?.messages).match(/cache_control/g)).toHaveLength(1);
});

it.each(['openai', 'openai-compatible'] as const)(
  'keeps cache fields off unsupported wire paths for %s',
  async (provider) => {
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('models.dev')) return claudeCatalog({});
        requests.push(JSON.parse(String(init?.body)));
        return Response.json(
          { error: { message: 'Fixture ends after request capture' } },
          { status: 400 },
        );
      }),
    );
    const gateway = modelGatewayFixture(provider, 'api');
    await expect(
      gateway.complete({
        provider,
        modelId: 'gpt-6.2-sol',
        tenantId: 'demo',
        messages: [identity, user],
      }),
    ).rejects.toThrow();
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).not.toMatch(
      /cache_control|prompt_cache_key|prompt_cache_options/,
    );
    if (provider === 'openai') {
      expect(requests[0]?.input).toMatchObject([
        { role: 'developer', content: identity.content },
        { role: 'user' },
      ]);
      expect(requests[0]?.instructions).toBeUndefined();
    }
  },
);
