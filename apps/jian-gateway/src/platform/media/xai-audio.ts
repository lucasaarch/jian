import type { AudioInput, GeneratedAudio } from '../../core/media/audio.js';
import { boundedFetch } from '../http-client/bounded-fetch.js';

const base = 'https://api.x.ai/v1';

function request(path: string, credential: string, body: FormData | string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(45_000);
  return boundedFetch(base + path, {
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

export async function speakXai(
  credential: string,
  text: string,
  signal?: AbortSignal,
): Promise<GeneratedAudio> {
  const response = await request(
    '/tts',
    credential,
    JSON.stringify({
      text,
      voice_id: 'eve',
      language: 'auto',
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
