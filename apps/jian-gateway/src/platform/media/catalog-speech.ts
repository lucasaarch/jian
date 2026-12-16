import { z } from 'zod';
import type { GeneratedAudio } from '#gateway/core/media/audio.js';
import { groqSpeechVoices, type SpeechSelection } from '#gateway/core/media/speech-selection.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';

const openAiVoices = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar',
];
const openRouterSpeechModel = 'x-ai/grok-voice-tts-1.0';

export function listDocumentedVoices(provider: 'groq' | 'openai') {
  const voices = provider === 'groq' ? groqSpeechVoices : openAiVoices.map((id) => ({ id }));
  return voices.map((voice) => ({ ...voice, label: voiceLabel(voice.id) }));
}

export async function listOpenRouterVoices(credential: string, signal: AbortSignal) {
  const response = await boundedFetch(
    'https://openrouter.ai/api/v1/models?output_modalities=speech',
    {
      headers: { authorization: `Bearer ${credential}` },
      redirect: 'error',
      signal,
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('OpenRouter could not list voices.');
  }
  const catalog = z
    .object({
      data: z.array(
        z.object({
          id: z.string(),
          supported_voices: z.array(z.string()).nullish(),
        }),
      ),
    })
    .parse(await response.json());
  const voices = catalog.data.find(({ id }) => id === openRouterSpeechModel)?.supported_voices;
  if (!voices?.length) throw new Error('The configured speech model has no available voices.');
  return voices.map((id) => ({ id, label: voiceLabel(id) }));
}

function voiceLabel(id: string) {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export async function speakFromCatalog(
  credential: string,
  selection: SpeechSelection,
  text: string,
  signal?: AbortSignal,
): Promise<GeneratedAudio> {
  const groq = selection.provider === 'groq';
  const voice = groqSpeechVoices.find(({ id }) => id === selection.voiceId);
  if (
    groq &&
    (!voice ||
      text.length > 200 ||
      (selection.language &&
        selection.language !== 'auto' &&
        voice.language !== selection.language))
  ) {
    throw new Error(
      'Choose an Orpheus voice for the selected language and use at most 200 characters.',
    );
  }
  const model = groq
    ? voice?.language === 'ar-SA'
      ? 'canopylabs/orpheus-arabic-saudi'
      : 'canopylabs/orpheus-v1-english'
    : openRouterSpeechModel;
  const mimeType = groq ? 'audio/wav' : 'audio/mpeg';
  const base = groq ? 'https://api.groq.com/openai/v1' : 'https://openrouter.ai/api/v1';
  const response = await boundedFetch(`${base}/audio/speech`, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      input: text,
      voice: selection.voiceId,
      response_format: groq ? 'wav' : 'mp3',
    }),
    signal,
  });
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!response.ok || (type !== mimeType && !(groq && type === 'audio/x-wav'))) {
    await response.body?.cancel();
    throw new Error('The speech provider did not return the requested audio format.');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new Error('The speech provider returned empty audio.');
  return { mimeType, bytes };
}
