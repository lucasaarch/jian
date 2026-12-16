/** Adapt the xAI transcription, voice catalog, and speech endpoints. */
import { z } from 'zod';
import type { AudioInput, GeneratedAudio } from '../types.js';
import { requestMedia } from './transport.js';

const base = 'https://api.x.ai/v1';

function request(path: string, credential: string, body: FormData | string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(45_000);
  return requestMedia(base + path, {
    method: 'POST',
    redirect: 'error',
    headers: {
      authorization: `Bearer ${credential}`,
      ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
    },
    body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

export async function transcribeXai(credential: string, input: AudioInput, signal?: AbortSignal) {
  const form = new FormData();
  const file = new Blob([new Uint8Array(Buffer.from(input.data, 'base64'))], {
    type: input.mediaType,
  });
  form.set('file', file, 'recording');
  const response = await request('/stt', credential, form, signal);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('The audio provider could not transcribe the recording.');
  }
  const result: unknown = await response.json();
  const text =
    result && typeof result === 'object' && 'text' in result && typeof result.text === 'string'
      ? result.text.trim()
      : '';
  if (!text || text.length > 100_000)
    throw new Error('The audio provider returned no usable transcript.');
  return text;
}

export async function listXaiVoices(credential: string, signal?: AbortSignal) {
  const response = await requestMedia(`${base}/tts/voices`, {
    headers: { authorization: `Bearer ${credential}` },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('xAI could not list voices.');
  }
  const { voices } = z
    .object({
      voices: z.array(z.object({ voice_id: z.string(), name: z.string() })),
    })
    .parse(await response.json());
  return voices.map(({ voice_id, name }) => ({ id: voice_id, label: name }));
}

export async function speakXai(
  credential: string,
  text: string,
  voiceId: string,
  signal?: AbortSignal,
  language = 'auto',
): Promise<GeneratedAudio> {
  const response = await request(
    '/tts',
    credential,
    JSON.stringify({
      text,
      voice_id: voiceId,
      language,
      output_format: { codec: 'mp3', sample_rate: 24000, bit_rate: 64000 },
    }),
    signal,
  );
  if (!response.ok || !/^audio\/mpeg(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw new Error('The audio provider did not return MP3 audio.');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new Error('The audio provider returned empty audio.');
  return { bytes, mimeType: 'audio/mpeg' };
}
