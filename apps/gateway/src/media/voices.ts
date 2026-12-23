import type { ModelConfig } from '@jian/contracts';
import { geminiVoices, openaiVoices, voicesForGroq, xaiVoices } from '@jian/contracts';
import { GROQ_BASE_URL, XAI_BASE_URL } from '../providers/catalog.js';

/** xAI is reached as an OpenAI-compatible server at its own address. */
export const isXai = (config: ModelConfig) =>
  config.provider === 'openai-compatible' && config.baseURL === XAI_BASE_URL;

const legacyVoices = new Set([
  'alloy',
  'ash',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
]);

/**
 * `voices` is what the model's listing names, for a router whose voices differ per model
 * (OpenRouter); the vendors here have one fixed set each.
 */
export function speechVoices(config: ModelConfig, voices: string[] = []) {
  if (config.provider === 'openrouter') {
    return {
      provider: 'OpenRouter',
      model: config.modelId,
      // Empty leaves the voice to the model's own default.
      defaultVoice: voices[0] ?? '',
      supportsInstructions: false,
      voices: voices.map((name) => ({ name })),
    };
  }
  if (config.provider === 'google') {
    return {
      provider: 'Gemini',
      model: config.modelId,
      defaultVoice: 'Kore',
      supportsInstructions: true,
      voices: geminiVoices.map(([name, character]) => ({ name, character })),
    };
  }
  if (config.provider === 'openai') {
    const legacy = /^tts-1(?:-hd)?(?:-|$)/.test(config.modelId);
    return {
      provider: 'OpenAI',
      model: config.modelId,
      defaultVoice: 'nova',
      supportsInstructions: !legacy,
      voices: openaiVoices
        .filter((name) => !legacy || legacyVoices.has(name))
        .map((name) => ({ name })),
    };
  }
  if (config.provider === 'openai-compatible' && config.baseURL === GROQ_BASE_URL) {
    const voices = voicesForGroq(config.modelId);
    if (!voices) throw new Error('Choose an Orpheus model for speech.');
    return {
      provider: 'Groq',
      model: config.modelId,
      defaultVoice: voices[0] ?? '',
      supportsInstructions: false,
      voices: voices.map((name) => ({ name })),
    };
  }
  if (isXai(config)) {
    return {
      provider: 'xAI',
      model: config.modelId,
      defaultVoice: 'eve',
      // Speech tags such as [pause] or <whisper> go inside the text; there is no style field.
      supportsInstructions: false,
      voices: xaiVoices.map((name) => ({ name })),
    };
  }
  throw new Error('Speech requires a Gemini, OpenAI or xAI API model, not a subscription login');
}

export function speechVoice(config: ModelConfig, requested?: string, voices?: string[]): string {
  const options = speechVoices(config, voices);
  if (!requested) return options.defaultVoice;
  // A model whose voices are not known here takes the name as given; it answers if wrong.
  if (!options.voices.length) return requested.trim();
  const voice = options.voices.find((v) => v.name.toLowerCase() === requested.trim().toLowerCase());
  if (voice) return voice.name;
  throw new Error(
    `Unsupported voice for ${options.provider} (${options.model}). Choose ${options.voices.map((v) => v.name).join(', ')}, or omit voice for ${options.defaultVoice}. Use list_speech_voices before choosing a voice.`,
  );
}
