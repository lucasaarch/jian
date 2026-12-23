import { REPLICATE_IMAGE_MODEL } from '@jian/contracts';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateReplicate } from '../src/media/replicate.js';
import { ProviderModels } from '../src/providers/discovery.js';
import { WebSearch } from '../src/web/service.js';
import { testServices } from './helpers/services.js';

it('keeps search credentials separate, honors the selected engine and falls back on removal', async () => {
  const { store, gatewayVault } = await testServices();
  const web = new WebSearch(store, gatewayVault, async (url, init) => {
    const headers = new Headers(init?.headers);
    if (String(url).includes('brave.com')) {
      expect(headers.get('X-Subscription-Token')).toBe('synthetic-brave');
      expect(headers.has('authorization')).toBe(false);
      return Response.json({
        web: {
          results: [{ title: 'Result', description: 'Example', url: 'https://example.com/' }],
        },
      });
    }
    expect(headers.get('authorization')).toBe('Bearer synthetic-tavily');
    return Response.json({ results: [] });
  });
  await web.configure({ provider: 'tavily', apiKey: 'synthetic-tavily' });
  await web.configure({ provider: 'brave', apiKey: 'synthetic-brave' });
  expect((await web.status()).provider).toBe('tavily');
  await web.choose({ provider: 'brave' });
  expect(await web.search('sample', { maxResults: 1, topic: 'general' })).toEqual([
    { title: 'Result', snippet: 'Example', url: 'https://example.com/' },
  ]);
  expect(await web.choose({ provider: 'auto' })).toMatchObject({
    automatic: true,
    provider: 'tavily',
  });
  await web.choose({ provider: 'brave' });
  await web.remove('brave');
  expect(await web.search('sample', { maxResults: 1, topic: 'general' })).toEqual([]);
  await expect(web.choose({ provider: 'brave' })).rejects.toThrow('Connect');
});

it('persists call preferences for this gateway only and checks account ownership', async () => {
  const first = await testServices();
  const token = 'synthetic-defaults-admin-token-32-characters';
  const app = createApp({ ...first, token, logger: false });
  try {
    for (const [method, url] of [
      ['GET', '/v1/live-call-defaults'],
      ['PUT', '/v1/live-call-defaults'],
      ['PATCH', '/v1/web-search'],
    ] as const) {
      expect((await app.inject({ url, method })).statusCode).toBe(401);
    }
    const account = await first.providers.createProvider({
      name: 'Cloud',
      kind: 'google',
      secret: 'synthetic-key',
    });
    const body = {
      mode: 'account',
      accountId: account.id,
      provider: 'google',
      language: 'pt-BR',
      voiceId: 'Kore',
    };
    await first.providers.setLiveCallDefaults(body);
    expect(await first.providers.liveCallDefaults()).toEqual(body);
    const second = await testServices();
    expect(await second.providers.liveCallDefaults()).toEqual({ mode: 'ask' });
    await expect(second.providers.setLiveCallDefaults(body)).rejects.toThrow('connected');
    await expect(
      first.providers.setLiveCallDefaults({ ...body, voiceId: 'invalid' }),
    ).rejects.toThrow();
  } finally {
    await app.close();
  }
});

it('only accepts Replicate as an image provider and keeps its token off the CDN', async () => {
  const { providers, gatewayVault } = await testServices();
  const providerModels = new ProviderModels({ providers, vault: gatewayVault });
  const account = await providers.createProvider({
    name: 'Images',
    kind: 'replicate',
    secret: 'synthetic-token',
  });
  const model = { providerId: account.id, modelId: REPLICATE_IMAGE_MODEL };
  expect((await providerModels.list(account.id)).models[0]?.id).toBe(model.modelId);
  await expect(providers.setModelDefaults({ conversation: model })).rejects.toThrow('cannot run');
  expect((await providers.setModelDefaults({ image: model })).image).toEqual(model);
  const image = await generateReplicate(
    async (url, init) => {
      if (String(url).includes('replicate.delivery')) {
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        return new Response(Buffer.from('89504e470d0a1a0a', 'hex'));
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-token');
      return Response.json({
        id: 'sample',
        status: 'succeeded',
        output: ['https://replicate.delivery/image.png'],
      });
    },
    'synthetic-token',
    model.modelId,
    'A lake',
    '1:1',
    AbortSignal.timeout(1000),
  );
  expect(image.mimeType).toBe('image/png');
});

it('persists xAI transcription, spoken language and voice separately from live calls', async () => {
  const { providers } = await testServices();
  const account = await providers.createProvider({
    name: 'xAI',
    kind: 'xai',
    secret: 'synthetic-key',
  });
  const audio = { providerId: account.id, modelId: 'grok-voice-transcribe-2.0' };
  const speech = {
    providerId: account.id,
    modelId: 'grok-tts',
    voiceName: 'aurora',
    language: 'pt-BR',
  };
  await providers.setModelDefaults({ audio, speech });
  expect(await providers.modelDefaults()).toMatchObject({ audio, speech });
  await providers.setLiveCallDefaults({
    mode: 'account',
    accountId: account.id,
    provider: 'xai',
    voiceId: 'liora',
  });
  expect(await providers.modelDefaults()).toMatchObject({ audio, speech });
});

it('sends multipart xAI transcription and the chosen spoken language on synthesis', async () => {
  const { MediaProviders } = await import('../src/media/providers.js');
  const client = new MediaProviders(async (url, init) => {
    if (String(url).endsWith('/stt')) {
      const form = init?.body as FormData;
      expect(form.get('model')).toBe('grok-voice-transcribe-2.0');
      expect([...form.keys()].at(-1)).toBe('file');
      return Response.json({ text: 'Hello' });
    }
    expect(String(url)).toMatch(/\/tts$/);
    expect(JSON.parse(String(init?.body))).toMatchObject({ language: 'pt-BR', voice_id: 'aurora' });
    return new Response('sample', { headers: { 'content-type': 'audio/mpeg' } });
  });
  const signal = AbortSignal.timeout(3000);
  const config = {
    provider: 'openai-compatible' as const,
    baseURL: 'https://api.x.ai/v1',
    modelId: 'grok-voice-transcribe-2.0',
  };
  expect(
    await client.analyze(
      config,
      'synthetic',
      { mimeType: 'audio/ogg', data: 'YWJj' },
      'Transcribe.',
      signal,
    ),
  ).toBe('Hello');
  await client.generate(
    'speech',
    { ...config, modelId: 'grok-tts' },
    'synthetic',
    'Hello',
    'aurora',
    signal,
    undefined,
    undefined,
    undefined,
    'pt-BR',
  );
});

it('separates Gemini 3.8 style from the spoken transcript and accepts its WAV response', async () => {
  const { MediaProviders } = await import('../src/media/providers.js');
  const client = new MediaProviders(async (url, init) => {
    expect(String(url)).toMatch(/\/interactions$/);
    const body = JSON.parse(String(init?.body));
    expect(body.input[0].content[0]).toMatchObject({
      text: 'Hello',
      annotations: [{ type: 'speech_metadata', style: expect.stringContaining('Portuguese') }],
    });
    expect(body.generation_config.speech_config).toEqual([{ voice: 'Kore' }]);
    return Response.json({
      steps: [{ type: 'model_output', content: [{ type: 'audio', data: 'YWJj' }] }],
    });
  });
  const media = await client.generate(
    'speech',
    { provider: 'google', modelId: 'gemini-3.8-flash-tts' },
    'synthetic',
    'Hello',
    'Kore',
    AbortSignal.timeout(3000),
    undefined,
    undefined,
    undefined,
    'pt-BR',
  );
  expect(media).toMatchObject({ mimeType: 'audio/wav', data: 'YWJj' });
});
