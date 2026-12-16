/** Read the Google voice catalog and render an MP3 from a supplied script. */
import { z } from 'zod';
import type { GeneratedAudio } from '../types.js';
import { speechLanguageName } from '../voices.js';
import { requestMedia } from './transport.js';

const base = 'https://generativelanguage.googleapis.com/v1beta';
const audioOutput = z.object({
  steps: z.array(
    z.object({
      type: z.string(),
      content: z.array(z.object({ type: z.string(), data: z.string().optional() })).optional(),
    }),
  ),
});
const voiceList = z.object({
  voices: z.array(z.object({ id: z.string(), display_name: z.string() })),
});

export async function listGeminiVoices(credential: string, signal?: AbortSignal) {
  const response = await requestMedia(`${base}/voices?type=prebuilt&page_size=1000`, {
    headers: { 'x-goog-api-key': credential },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Gemini could not list voices.');
  }
  const { voices } = voiceList.parse(await response.json());
  return voices.map(({ id, display_name }) => ({ id, label: display_name }));
}

export async function speakGemini(
  credential: string,
  text: string,
  voiceId: string,
  signal?: AbortSignal,
  language = 'auto',
): Promise<GeneratedAudio> {
  const timeout = AbortSignal.timeout(60_000);
  const response = await requestMedia(`${base}/interactions`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'x-goog-api-key': credential, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'user_input',
          content: [
            {
              type: 'text',
              text,
              ...(language === 'auto'
                ? {}
                : {
                    annotations: [
                      {
                        type: 'speech_metadata',
                        style: `Speak in ${speechLanguageName(language)}.`,
                      },
                    ],
                  }),
            },
          ],
        },
      ],
      response_format: { type: 'audio', mime_type: 'audio/wav' },
      generation_config: { speech_config: [{ voice: voiceId }] },
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Gemini could not generate speech.');
  }
  const { steps } = audioOutput.parse(await response.json());
  const audio = steps
    .filter(({ type }) => type === 'model_output')
    .flatMap(({ content }) => content ?? [])
    .findLast(({ type, data }) => type === 'audio' && data);
  const bytes = Buffer.from(audio?.data ?? '', 'base64');
  if (
    bytes.length <= 44 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Gemini did not return WAV audio.');
  }
  return { bytes, mimeType: 'audio/wav' };
}
