/**
 * Resolve effective media defaults at call time and open only the selected
 * tenant credential. The Desktop catalog and the turn's tools use the same
 * supported voices and image defaults as Settings.
 */
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { readAgentDefaults, readTenantDefaults } from '#gateway/features/defaults/selections.js';
import { speechProviders } from '#gateway/features/defaults/settings.js';
import {
  findProvider,
  openProviderCredential,
  type ProviderKind,
  selectActiveProvider,
} from '#gateway/features/providers/accounts.js';
import {
  listDocumentedVoices,
  listOpenRouterVoices,
  speakFromCatalog,
} from './providers/catalog-speech.js';
import { listGeminiVoices, speakGemini } from './providers/gemini-speech.js';
import { generateProviderImage } from './providers/image.js';
import { speakOpenAi } from './providers/openai-speech.js';
import { transcribeFile, transcribeGemini } from './providers/transcription.js';
import { listXaiVoices, speakXai, transcribeXai } from './providers/xai-audio.js';
import {
  type AudioInput,
  type ImageGenerationSelection,
  MediaConfigurationError,
  maxAudioBytes,
  maxMediaBytes,
  type SpeechProvider,
  type SpeechSelection,
} from './types.js';

export async function mediaCredential(tenantId: string, provider: ProviderKind, accountId: string) {
  const account = await selectActiveProvider(db, tenantId, provider, accountId);
  if (account.mode !== 'api') throw new MediaConfigurationError('Choose a provider API account.');
  return openProviderCredential(credentials, account);
}

export async function readMediaDefaults(tenantId: string, agentId?: string) {
  return agentId
    ? (await readAgentDefaults(db, tenantId, agentId))?.effective
    : await readTenantDefaults(db, tenantId);
}

export async function transcribeAudio(
  tenantId: string,
  agentId: string | undefined,
  input: AudioInput,
  signal: AbortSignal,
) {
  if (Buffer.byteLength(input.data, 'base64') > maxAudioBytes) {
    throw new MediaConfigurationError('Audio attachments can be up to 10 MB.');
  }
  const defaults = await readMediaDefaults(tenantId, agentId);
  const account = defaults?.audioAccountId
    ? await findProvider(db, tenantId, defaults.audioAccountId)
    : null;
  const provider = speechProviders.safeParse(account?.provider);
  if (!account || !provider.success)
    throw new MediaConfigurationError(
      'Choose a transcription account in Agent defaults or Settings → Defaults.',
    );

  const token = await mediaCredential(tenantId, provider.data, account.id);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  if (provider.data === 'google') return transcribeGemini(token, input, deadline);
  if (provider.data === 'xai') return transcribeXai(token, input, deadline);
  return transcribeFile(provider.data, token, input, deadline);
}

export async function speechVoices(
  tenantId: string,
  provider: SpeechProvider,
  accountId: string,
  signal: AbortSignal,
) {
  const token = await mediaCredential(tenantId, provider, accountId);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  switch (provider) {
    case 'groq':
    case 'openai':
      return listDocumentedVoices(provider);
    case 'google':
      return listGeminiVoices(token, deadline);
    case 'openrouter':
      return listOpenRouterVoices(token, deadline);
    case 'xai':
      return listXaiVoices(token, deadline);
  }
}

export async function generateSpeech(
  tenantId: string,
  selection: SpeechSelection,
  text: string,
  signal: AbortSignal,
) {
  const { provider, accountId, voiceId, language } = selection;
  const token = await mediaCredential(tenantId, provider, accountId);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(50_000)]);
  let audio: Awaited<ReturnType<typeof speakOpenAi>>;
  switch (provider) {
    case 'openai':
      audio = await speakOpenAi(token, text, voiceId, language ?? 'auto', deadline);
      break;
    case 'google':
      audio = await speakGemini(token, text, voiceId, deadline, language);
      break;
    case 'xai':
      audio = await speakXai(token, text, voiceId, deadline, language);
      break;
    case 'openrouter':
    case 'groq':
      audio = await speakFromCatalog(token, selection, text, deadline);
      break;
  }
  if (!audio.bytes.length || audio.bytes.length > maxAudioBytes)
    throw new Error('Generated speech exceeded the audio limit.');
  return audio;
}

export async function generateImage(
  tenantId: string,
  selection: ImageGenerationSelection,
  prompt: string,
  signal: AbortSignal,
) {
  const token = await mediaCredential(tenantId, selection.provider, selection.accountId);
  const image = await generateProviderImage(selection, token, prompt, signal);
  if (!image.bytes.length || image.bytes.length > maxMediaBytes)
    throw new Error('Generated image exceeded the media limit.');
  return image;
}
