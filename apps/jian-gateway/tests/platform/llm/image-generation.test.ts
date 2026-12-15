import { afterEach, expect, it, vi } from 'vitest';
import type { ImageProvider } from '../../../src/core/images/image-models.js';
import { modelGatewayFixture } from './provider-fixture.js';

const prompt = 'A watercolor of a garden.';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVx8AAAAASUVORK5CYII=',
  'base64',
);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const accountId = 'test-account';
const tenantId = 'fixture';

function generate(provider: ImageProvider, modelId: string) {
  return modelGatewayFixture(provider, 'api').generate({
    tenantId,
    selection: { provider, accountId, modelId },
    prompt,
  });
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  [
    'openai',
    'gpt-image-2.6-flare',
    'https://api.openai.com/v1/images/generations',
    png,
    'image/png',
  ],
  ['xai', 'grok-imagine-image-2.0', 'https://api.x.ai/v1/images/generations', jpeg, 'image/jpeg'],
  [
    'openrouter',
    'google/gemini-3.1-flash-image',
    'https://openrouter.ai/api/v1/images',
    png,
    'image/png',
  ],
] as const)(
  'generates using the selected %s image model and API account',
  async (provider, model, endpoint, bytes, mimeType) => {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(url).toBe(endpoint);
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-key');
      expect(JSON.parse(String(init.body))).toMatchObject({
        model,
        prompt,
        ...(provider === 'xai' && { response_format: 'b64_json' }),
      });
      return Response.json({ data: [{ b64_json: bytes.toString('base64') }] });
    });
    await expect(generate(provider, model)).resolves.toEqual({ bytes, mimeType });
  },
);

it('uses the final Gemini image and omits intermediate thought images', async () => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent',
    );
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe('synthetic-key');
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, inlineData: { data: jpeg.toString('base64') } },
              { inlineData: { data: png.toString('base64') } },
            ],
          },
        },
      ],
    });
  });
  await expect(generate('google', 'gemini-3.1-flash-image')).resolves.toEqual({
    bytes: png,
    mimeType: 'image/png',
  });
});

it('lists image models from OpenRouter’s image catalog', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url).toBe('https://openrouter.ai/api/v1/images/models');
    return Response.json({
      data: [
        { id: 'google/gemini-3.1-flash-image', name: 'Gemini Image' },
        {
          id: 'recraft/recraft-v4-vector',
          supported_parameters: { output_format: { values: ['svg'] } },
        },
      ],
    });
  });
  await expect(
    modelGatewayFixture('openrouter', 'api').listImageModels(tenantId, 'openrouter', accountId),
  ).resolves.toEqual([{ id: 'google/gemini-3.1-flash-image', label: 'Gemini Image' }]);
});

it('downloads the Replicate prediction output without exposing the API token', async () => {
  const output = 'https://cdn.replicate.delivery/generated.png';
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    if (String(url) === output) {
      expect(new Headers(init.headers).get('authorization')).toBeNull();
      return new Response(png);
    }
    expect(url).toBe(
      'https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions',
    );
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-key');
    return Response.json({ id: 'testid', status: 'succeeded', output: [output] });
  });
  await expect(generate('replicate', 'black-forest-labs/flux-schnell')).resolves.toEqual({
    bytes: png,
    mimeType: 'image/png',
  });
});

it('rejects Replicate output hosted outside its CDN', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    return Response.json({
      id: 'testid',
      status: 'succeeded',
      output: ['https://unrelated.example/image.png'],
    });
  });
  await expect(generate('replicate', 'black-forest-labs/flux-schnell')).rejects.toThrow();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((url) => new URL(url).origin === 'https://api.replicate.com')).toBe(true);
});
