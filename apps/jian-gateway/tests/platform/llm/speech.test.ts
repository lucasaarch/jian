import { afterEach, expect, it, vi } from 'vitest';
import { listGeminiVoices, speakGemini } from '../../../src/platform/media/gemini-speech.js';
import { speakOpenAi } from '../../../src/platform/media/openai-speech.js';
import { transcribeFile } from '../../../src/platform/media/transcription.js';
import { listXaiVoices, speakXai } from '../../../src/platform/media/xai-audio.js';

afterEach(() => vi.unstubAllGlobals());

it('uses a discovered Gemini voice and returns playable WAV bytes', async () => {
  const wav = Buffer.alloc(46);
  wav.write('RIFF');
  wav.write('WAVE', 8);
  vi.stubGlobal('fetch', async (input: URL | string, request: RequestInit) => {
    const url = new URL(input);
    expect(url.host).toBe('generativelanguage.googleapis.com');
    expect(new Headers(request.headers).get('x-goog-api-key')).toBe('fixture-key');
    if (url.pathname === '/v1beta/voices') {
      return Response.json({ voices: [{ id: 'Aoede', display_name: 'Aoede' }] });
    }
    expect(url.pathname).toBe('/v1beta/interactions');
    expect(JSON.parse(String(request.body))).toMatchObject({
      generation_config: { speech_config: [{ voice: 'Aoede' }] },
      response_format: { type: 'audio', mime_type: 'audio/wav' },
    });
    return Response.json({
      steps: [{ type: 'model_output', content: [{ type: 'audio', data: wav.toString('base64') }] }],
    });
  });
  const [voice] = await listGeminiVoices('fixture-key');
  if (!voice) throw new Error('Expected a Gemini voice.');
  const result = await speakGemini('fixture-key', 'A fixture line.', voice.id);
  expect(result.mimeType).toBe('audio/wav');
  expect(Buffer.from(result.bytes)).toEqual(wav);
});

it('uses the xAI catalog voice ID for MP3 synthesis', async () => {
  vi.stubGlobal('fetch', async (input: URL | string, request: RequestInit) => {
    const url = new URL(input);
    expect(url.host).toBe('api.x.ai');
    if (url.pathname === '/v1/tts/voices') {
      return Response.json({ voices: [{ voice_id: 'ara', name: 'Ara' }] });
    }
    expect(url.pathname).toBe('/v1/tts');
    expect(JSON.parse(String(request.body))).toMatchObject({ voice_id: 'ara', language: 'pt-BR' });
    return new Response('synthetic mp3', { headers: { 'content-type': 'audio/mpeg' } });
  });
  const [voice] = await listXaiVoices('fixture-key');
  if (!voice) throw new Error('Expected an xAI voice.');
  expect(voice).toEqual({ id: 'ara', label: 'Ara' });
  const result = await speakXai('fixture-key', 'A fixture line.', voice.id, undefined, 'pt-BR');
  expect(result.mimeType).toBe('audio/mpeg');
});

it('uploads a browser recording to Groq with the Whisper transcription model', async () => {
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(new Headers(request.headers).get('authorization')).toBe('Bearer fixture-key');
    const body = request.body as FormData;
    expect(body.get('model')).toBe('whisper-large-v3-turbo');
    expect(body.get('file')).toMatchObject({ name: 'recording.webm', type: 'audio/webm' });
    return Response.json({ text: ' A fixture transcript. ' });
  });
  await expect(
    transcribeFile('groq', 'fixture-key', {
      data: Buffer.from('synthetic-audio').toString('base64'),
      mediaType: 'audio/webm',
    }),
  ).resolves.toBe('A fixture transcript.');
});

it('collects PCM from OpenAI Realtime and packages it as a WAV', async () => {
  class FixtureSocket extends EventTarget {
    static CLOSING = 2;
    readyState = 1;
    constructor(url: string, options: { headers: Record<string, string> }) {
      super();
      expect(url).toContain('model=gpt-realtime-2.1-mini');
      expect(options.headers.authorization).toBe('Bearer fixture-key');
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(payload: string) {
      expect(JSON.parse(payload)).toMatchObject({
        type: 'response.create',
        response: {
          output_modalities: ['audio'],
          audio: { output: { voice: 'marin' } },
        },
      });
      for (const data of [
        { type: 'response.output_audio.delta', delta: 'AQACAA==' },
        { type: 'response.done', response: { status: 'completed' } },
      ])
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
    }
    close() {
      this.readyState = FixtureSocket.CLOSING;
      this.dispatchEvent(new Event('close'));
    }
  }
  vi.stubGlobal('WebSocket', FixtureSocket);
  const result = await speakOpenAi(
    'fixture-key',
    'A fixture line.',
    'marin',
    'pt-BR',
    AbortSignal.timeout(1000),
  );
  const wav = Buffer.from(result.bytes);
  expect(result.mimeType).toBe('audio/wav');
  expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
  expect(wav.readUInt32LE(24)).toBe(24_000);
  expect([...wav.subarray(44)]).toEqual([1, 0, 2, 0]);
});
