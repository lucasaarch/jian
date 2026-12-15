import type { Logger } from '../ports/index.js';
import type { RuntimeTool } from '../runtime/runtime-tools.js';
import type { GatewayDefaults } from '../settings/gateway-defaults.js';
import type { GeneratedMedia, GeneratedMediaStore, MediaTurnScope } from './generated-media.js';

import {
  groqSpeechVoices,
  type SpeechProvider,
  type SpeechSelection,
  speechLanguageName,
} from './speech-selection.js';

export const audioInputTypes = [
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
  'audio/aac',
  'audio/opus',
] as const;
export const generatedAudioTypes = ['audio/mpeg', 'audio/wav'] as const;
export type GeneratedAudio = GeneratedMedia<(typeof generatedAudioTypes)[number]>;
export type GeneratedAudioStore = GeneratedMediaStore<GeneratedAudio['mimeType']>;
export const maxSpeechLength = 4_000;
export const maxAudioBytes = 10 * 1024 * 1024;

export interface AudioInput {
  data: string;
  mediaType: (typeof audioInputTypes)[number];
}

export interface AudioGateway {
  transcribe(
    tenantId: string,
    accountId: string,
    input: AudioInput,
    signal?: AbortSignal,
  ): Promise<string>;
  listVoices(
    tenantId: string,
    provider: SpeechProvider,
    accountId: string,
  ): Promise<{ id: string; label: string; language?: string }[]>;
  speak(
    tenantId: string,
    selection: SpeechSelection,
    text: string,
    signal?: AbortSignal,
  ): Promise<GeneratedAudio>;
}

export class AudioNotConfiguredError extends Error {}

export class ConversationAudio {
  constructor(
    private readonly deps: {
      gatewayDefaults: Pick<GatewayDefaults, 'audioAccount' | 'speech'>;
      audioGateway: AudioGateway;
      generatedAudioStore: GeneratedAudioStore;
      logger: Pick<Logger, 'warn'>;
    },
  ) {}

  async transcribe(tenantId: string, input: AudioInput, signal?: AbortSignal, agentId?: string) {
    const accountId = await this.deps.gatewayDefaults.audioAccount(tenantId, agentId);
    if (!accountId) {
      throw new AudioNotConfiguredError(
        'Choose a transcription account in Agent defaults or Settings → Defaults.',
      );
    }
    signal?.throwIfAborted();
    return this.deps.audioGateway.transcribe(tenantId, accountId, input, signal);
  }

  async forTurn(scope: MediaTurnScope, signal?: AbortSignal): Promise<RuntimeTool | undefined> {
    const selection = await this.deps.gatewayDefaults.speech(scope.tenantId, scope.agentId);
    if (!selection) return undefined;
    const maxLength = selection.provider === 'groq' ? 200 : maxSpeechLength;
    const language =
      selection.provider === 'groq'
        ? groqSpeechVoices.find(({ id }) => id === selection.voiceId)?.language
        : selection.language;
    const scriptLanguage =
      language && language !== 'auto'
        ? `the configured language, ${speechLanguageName(language)}, unless the user requests another language supported by this voice`
        : 'the user’s language';
    return {
      spec: {
        name: 'generate_speech',
        description: `Send a playable AI-generated voice reply in this conversation when the user asks for audio. Write the exact words to speak in ${scriptLanguage}. Include only the requested content. Jian uses this agent’s configured voice and attaches the audio automatically.`,
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', minLength: 1, maxLength } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      execute: async (input) => {
        const text =
          input && typeof input === 'object' && 'text' in input && typeof input.text === 'string'
            ? input.text.trim()
            : '';
        if (!text || text.length > maxLength) {
          return { error: `Provide text of up to ${maxLength} characters.` };
        }
        try {
          signal?.throwIfAborted();
          const audio = await this.deps.audioGateway.speak(scope.tenantId, selection, text, signal);
          signal?.throwIfAborted();
          const audioId = await this.deps.generatedAudioStore.save(scope, audio, text);
          return { audioId, message: 'The generated voice reply is attached to the conversation.' };
        } catch {
          signal?.throwIfAborted();
          this.deps.logger.warn('Speech generation failed', { provider: selection.provider });
          return { error: 'Could not generate speech with the configured voice account.' };
        }
      },
    };
  }
}
