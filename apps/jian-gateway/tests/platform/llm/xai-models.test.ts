import { afterEach, expect, it, vi } from 'vitest';
import { modelResponse } from '../../../src/platform/http/schemas/llm.js';
import { modelGatewayFixture } from './provider-fixture.js';

afterEach(() => vi.unstubAllGlobals());

it('returns the xAI catalog even when a media model has no token limits', async () => {
  vi.stubGlobal('fetch', async (input: URL | string) => {
    if (new URL(input).hostname === 'models.dev') {
      return Response.json({
        xai: {
          models: {
            'grok-test': {
              limit: { context: 8192, output: 2048 },
              modalities: { output: ['text'] },
            },
            'grok-imagine-test': {
              limit: { context: 0, output: 0 },
              modalities: { output: ['video'] },
            },
          },
        },
      });
    }
    expect(new URL(input).pathname).toBe('/models');
    return Response.json({ data: [{ id: 'grok-test' }, { id: 'grok-imagine-test' }] });
  });
  const models = await modelGatewayFixture('xai', 'api').listModels('tenant', 'xai');
  const response = modelResponse.array().parse(models);
  expect(response).toMatchObject([
    { id: 'grok-test', contextWindow: 8192, maxOutputTokens: 2048 },
    {
      id: 'grok-imagine-test',
      outputModalities: ['video'],
      contextWindow: undefined,
      maxOutputTokens: undefined,
    },
  ]);
});
