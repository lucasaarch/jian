import { afterEach, expect, it, vi } from 'vitest';
import { modelGatewayFixture } from './provider-fixture.js';

const bytes = Buffer.from('synthetic audio');
const account = modelGatewayFixture('xai', 'api');
const selection = { provider: 'xai', accountId: 'test-account', voiceId: 'eve' } as const;

afterEach(() => vi.unstubAllGlobals());

it('uploads audio as a file and reads only the speech transcript', async () => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.x.ai/v1/stt');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-key');
    const file = (init.body as FormData).get('file');
    expect(file).toBeInstanceOf(Blob);
    expect(Buffer.from(await (file as Blob).arrayBuffer())).toEqual(bytes);
    return Response.json({ text: '  A synthetic transcript.  ', words: [{ word: 'fixture' }] });
  });
  await expect(
    account.transcribe('fixture', 'test-account', {
      data: bytes.toString('base64'),
      mediaType: 'audio/wav',
    }),
  ).resolves.toBe('A synthetic transcript.');
});

it('requests MP3 speech and rejects non-audio responses from the provider', async () => {
  const upstream = vi.fn(async (url: string, request: RequestInit) => {
    expect(url).toBe('https://api.x.ai/v1/tts');
    expect(JSON.parse(String(request.body))).toMatchObject({
      text: 'A voice reply.',
      output_format: { codec: 'mp3' },
    });
    return new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } });
  });
  vi.stubGlobal('fetch', upstream);
  const output = await account.speak('fixture', selection, 'A voice reply.');
  expect(output.mimeType).toBe('audio/mpeg');
  expect(Buffer.from(output.bytes)).toEqual(bytes);
  upstream.mockResolvedValueOnce(Response.json({ error: 'synthetic gateway error' }));
  await expect(account.speak('fixture', selection, 'A voice reply.')).rejects.toThrow(
    'The audio provider did not return MP3 audio.',
  );
});

it('delivers image and audio bytes inline to Gemini in the same chat turn', async () => {
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
    if (String(url).includes('models.dev')) return Response.json({});
    requests.push(JSON.parse(String(request.body)));
    return Response.json({ error: { message: 'End after capturing the prompt' } }, { status: 400 });
  });
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVx8AAAAASUVORK5CYII=';
  const audio = bytes.toString('base64');
  await expect(
    modelGatewayFixture('google', 'api').complete({
      tenantId: 'fixture',
      provider: 'google',
      modelId: 'gemini-fixture',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe the image and the recording.' },
            { type: 'image', mediaType: 'image/png', data: png },
            { type: 'file', mediaType: 'audio/wav', data: audio },
          ],
        },
      ],
    }),
  ).rejects.toThrow();
  expect(requests[0]).toMatchObject({
    contents: [
      {
        role: 'user',
        parts: [
          { text: 'Describe the image and the recording.' },
          { inlineData: { mimeType: 'image/png', data: png } },
          { inlineData: { mimeType: 'audio/wav', data: audio } },
        ],
      },
    ],
  });
});
