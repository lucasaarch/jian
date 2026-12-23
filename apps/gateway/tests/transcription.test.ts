import { supportsModelRole } from '@jian/contracts';
import { expect, it } from 'vitest';
import { MediaProviders } from '../src/media/providers.js';
import { testServices } from './helpers/services.js';

const audio = { mimeType: 'audio/ogg' as const, data: Buffer.from('ogg').toString('base64') };
const signal = AbortSignal.timeout(1000);

it('asks a busy provider again instead of losing the voice note', async () => {
  let calls = 0;
  const client = new MediaProviders(async () => {
    calls++;

    return calls < 3
      ? new Response('overloaded', { status: 503 })
      : Response.json({ candidates: [{ content: { parts: [{ text: 'Call me at five.' }] } }] });
  }, [0, 0]);

  expect(
    await client.analyze(
      { provider: 'google', modelId: 'gemini-3.8-flash' },
      'synthetic-key',
      audio,
      'Transcribe.',
      signal,
    ),
  ).toBe('Call me at five.');
  expect(calls).toBe(3);
});

it('transcribes on a Whisper server the owner runs, without a key', async () => {
  const seen: Array<{ url: string; auth: string | null; model: string }> = [];
  const client = new MediaProviders(async (url, options) => {
    const form = options?.body as FormData;

    seen.push({
      url: String(url),
      auth: new Headers(options?.headers).get('authorization'),
      model: String(form.get('model')),
    });

    return Response.json({ text: 'Call me at five.' });
  }, []);

  const text = await client.analyze(
    {
      provider: 'openai-compatible',
      modelId: 'Systran/faster-whisper-small',
      baseURL: 'http://whisper:8000/v1',
    },
    '',
    audio,
    'Transcribe.',
    signal,
  );

  expect(text).toBe('Call me at five.');
  expect(seen).toEqual([
    {
      url: 'http://whisper:8000/v1/audio/transcriptions',
      auth: null,
      model: 'Systran/faster-whisper-small',
    },
  ]);
});

it('routes the homologated xAI transcription model to its speech-to-text endpoint', async () => {
  let seen: { url: string; model: string } | undefined;
  const client = new MediaProviders(async (url, options) => {
    const form = options?.body as FormData;
    seen = { url: String(url), model: String(form.get('model')) };
    return Response.json({ text: 'A short synthetic transcript.' });
  }, []);

  const text = await client.analyze(
    {
      provider: 'openai-compatible',
      modelId: 'grok-voice-transcribe-2.0',
      baseURL: 'https://api.x.ai/v1',
    },
    'synthetic-xai-key',
    audio,
    'Transcribe.',
    signal,
  );

  expect(text).toBe('A short synthetic transcript.');
  expect(seen).toEqual({
    url: 'https://api.x.ai/v1/stt',
    model: 'grok-voice-transcribe-2.0',
  });
});

it('adds Groq with a key and routes transcription through the OpenAI API', async () => {
  const services = await testServices();

  await expect(services.providers.createProvider({ name: 'Groq', kind: 'groq' })).rejects.toThrow(
    'API key',
  );
  const groq = await services.providers.createProvider({
    name: 'Groq',
    kind: 'groq',
    secret: 'gsk_synthetic',
  });
  const viaGroq = await services.providers.selectedModel(
    { providerId: groq.id, modelId: 'whisper-large-v3-turbo' },
    services.store.db,
  );
  expect(viaGroq.config).toMatchObject({
    provider: 'openai-compatible',
    baseURL: 'https://api.groq.com/openai/v1',
    providerId: groq.id,
  });
  // Whisper is for incoming audio; chat models from the same provider are for conversation.
  const model = (id: string) => ({ id, inputModalities: [], outputModalities: [], known: false });

  expect(supportsModelRole(groq, model('whisper-large-v3-turbo'), 'audio')).toBe(true);
  expect(supportsModelRole(groq, model('whisper-large-v3-turbo'), 'conversation')).toBe(false);
  expect(supportsModelRole(groq, model('llama-3.3-70b-versatile'), 'audio')).toBe(false);
});

it('adds xAI with a key and routes Grok through the OpenAI API at xAI', async () => {
  const services = await testServices();

  await expect(services.providers.createProvider({ name: 'xAI', kind: 'xai' })).rejects.toThrow(
    'API key',
  );

  const xai = await services.providers.createProvider({
    name: 'xAI',
    kind: 'xai',
    secret: 'xai_synthetic',
  });

  const viaXai = await services.providers.selectedModel(
    { providerId: xai.id, modelId: 'grok-4' },
    services.store.db,
  );

  expect(viaXai.config).toMatchObject({
    provider: 'openai-compatible',
    baseURL: 'https://api.x.ai/v1',
    providerId: xai.id,
    modelId: 'grok-4',
  });

  const model = (id: string) => ({ id, inputModalities: [], outputModalities: [], known: false });

  expect(supportsModelRole(xai, model('grok-4'), 'conversation')).toBe(true);
  expect(supportsModelRole(xai, model('grok-4'), 'audio')).toBe(false);
  expect(supportsModelRole(xai, model('grok-voice-transcribe-2.0'), 'audio')).toBe(true);
  // Images from its image models, speech from its one text-to-speech endpoint.
  expect(supportsModelRole(xai, model('grok-imagine-image'), 'image')).toBe(true);
  expect(supportsModelRole(xai, model('grok-4'), 'image')).toBe(false);
  expect(supportsModelRole(xai, model('grok-tts'), 'speech')).toBe(true);
  expect(supportsModelRole(xai, model('grok-4'), 'speech')).toBe(false);
});

it('says what the provider refused, with its key masked', async () => {
  const client = new MediaProviders(
    async () =>
      Response.json(
        {
          error: {
            message: 'file must be one of flac mp3 ogg; key gsk_synthetic_12345678 was used',
            type: 'invalid_request_error',
          },
        },
        { status: 400 },
      ),
    [],
  );

  await expect(
    client.analyze(
      {
        provider: 'openai-compatible',
        modelId: 'whisper-large-v3',
        baseURL: 'https://api.groq.com/openai/v1',
      },
      'gsk_synthetic_12345678',
      audio,
      'Transcribe.',
      signal,
    ),
  ).rejects.toThrow(
    'Media provider answered HTTP 400 — file must be one of flac mp3 ogg; key [REDACTED] was used',
  );
});
