import type { Logger } from '../ports/index.js';
import type { RuntimeTool } from '../runtime/runtime-tools.js';
import type { GatewayDefaults } from '../settings/gateway-defaults.js';
import type { GeneratedMedia, GeneratedMediaStore, MediaTurnScope } from './generated-media.js';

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
export const generatedAudioTypes = ['audio/mpeg'] as const;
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
  speak(
    tenantId: string,
    accountId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<GeneratedAudio>;
}

export class AudioNotConfiguredError extends Error {}

export class ConversationAudio {
  constructor(
    private readonly deps: {
      gatewayDefaults: Pick<GatewayDefaults, 'audioAccount'>;
      audioGateway: AudioGateway;
      generatedAudioStore: GeneratedAudioStore;
      logger: Pick<Logger, 'warn'>;
    },
  ) {}

  async transcribe(tenantId: string, input: AudioInput, signal?: AbortSignal) {
    const accountId = await this.deps.gatewayDefaults.audioAccount(tenantId);
    if (!accountId) {
      throw new AudioNotConfiguredError(
        'Choose an xAI API account for audio in Settings → Defaults.',
      );
    }
    signal?.throwIfAborted();
    return this.deps.audioGateway.transcribe(tenantId, accountId, input, signal);
  }

  async forTurn(scope: MediaTurnScope, signal?: AbortSignal): Promise<RuntimeTool | undefined> {
    const accountId = await this.deps.gatewayDefaults.audioAccount(scope.tenantId);
    if (!accountId) return undefined;
    return {
      spec: {
        name: 'generate_speech',
        description:
          'Send a playable AI-generated voice reply in this conversation when the user asks for audio. Supply the exact words to speak in the user’s language. Include only the requested content. Jian attaches the audio automatically.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', minLength: 1, maxLength: maxSpeechLength } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      execute: async (input) => {
        const text =
          input && typeof input === 'object' && 'text' in input && typeof input.text === 'string'
            ? input.text.trim()
            : '';
        if (!text || text.length > maxSpeechLength) {
          return { error: `Provide text of up to ${maxSpeechLength} characters.` };
        }
        try {
          signal?.throwIfAborted();
          const audio = await this.deps.audioGateway.speak(scope.tenantId, accountId, text, signal);
          signal?.throwIfAborted();
          const audioId = await this.deps.generatedAudioStore.save(scope, audio);
          return { audioId, message: 'The generated voice reply is attached to the conversation.' };
        } catch {
          signal?.throwIfAborted();
          this.deps.logger.warn('Speech generation failed', { provider: 'xai' });
          return { error: 'Could not generate speech with the configured xAI account.' };
        }
      },
    };
  }
}
