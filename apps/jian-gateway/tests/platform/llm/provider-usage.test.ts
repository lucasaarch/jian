import { afterEach, expect, it, vi } from 'vitest';
import { claudeCatalog, claudeResponse, modelGatewayFixture } from './provider-fixture.js';

afterEach(() => vi.unstubAllGlobals());

it('reports subscription tokens for cache reads and writes without a dollar estimate', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url).includes('models.dev')
        ? claudeCatalog({ input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 })
        : claudeResponse(),
    ),
  );
  const gateway = modelGatewayFixture('anthropic', 'subscription');
  const result = await gateway.complete({
    provider: 'anthropic',
    modelId: 'test-model',
    tenantId: 'demo',
    messages: [{ role: 'user', content: 'Answer briefly.' }],
  });
  expect(result.usage).toMatchObject({
    inputTokens: 1_000,
    cachedInputTokens: 600,
    cacheWriteInputTokens: 100,
    outputTokens: 100,
    costUsd: null,
  });
});
