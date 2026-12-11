import { afterEach, expect, it, vi } from 'vitest';
import { ModelMetadata } from '../../../src/platform/llm/model-metadata.js';
import { claudeCatalog } from './provider-fixture.js';

const usage = {
  inputTokens: 1_000,
  outputTokens: 100,
  totalTokens: 1_100,
  cachedInputTokens: 600,
  cacheWriteInputTokens: 100,
  costUsd: null,
};
const tariff = { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 };

afterEach(() => vi.unstubAllGlobals());

it('charges each input token at its own rate and rejects impossible counts', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => claudeCatalog(tariff)),
  );
  const metadata = new ModelMetadata();
  await metadata.load();
  expect(metadata.estimateCost('anthropic', 'test-model', usage)).toBeCloseTo(0.00197, 10);
  expect(
    metadata.estimateCost('anthropic', 'test-model', { ...usage, inputTokens: 699 }),
  ).toBeNull();
});

it('returns an unknown estimate when the cache-write rate is missing', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => claudeCatalog({ input: 2, output: 10, cache_read: 0.2 })),
  );
  const metadata = new ModelMetadata();
  await metadata.load();
  expect(metadata.estimateCost('anthropic', 'test-model', usage)).toBeNull();
});

it('prices a legacy OpenAI cached read when the tariff has no separate cache-write bucket', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        openai: { models: { 'legacy-model': { cost: { input: 2, output: 10, cache_read: 0.2 } } } },
      }),
    ),
  );
  const metadata = new ModelMetadata();
  await metadata.load();
  expect(
    metadata.estimateCost('openai', 'legacy-model', {
      ...usage,
      cacheWriteInputTokens: null,
    }),
  ).toBeCloseTo(0.00192, 10);
});
