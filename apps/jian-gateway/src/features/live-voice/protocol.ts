/** Voice provider settings and the Desktop's typed-message and streaming contracts. */
import { z } from 'zod';
import { chatModelProviders } from '#gateway/features/providers/accounts.js';

export const liveProviders = ['openai', 'xai', 'google'] as const;
export type LiveProvider = (typeof liveProviders)[number];

export const liveVoices = {
  openai: ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'],
  google: ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede'],
} as const satisfies Record<Exclude<LiveProvider, 'xai'>, readonly string[]>;

export const liveLanguages = [
  'pt-BR',
  'pt-PT',
  'en-US',
  'en-GB',
  'es-MX',
  'es-ES',
  'fr-FR',
  'de-DE',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'hi-IN',
  'cmn-CN',
] as const;

export const liveVoiceIdPattern = /^[a-z0-9_.-]{1,128}$/i;
export type LiveLanguage = (typeof liveLanguages)[number];

export interface LiveVoicePreferences {
  voiceId?: string;
  language?: LiveLanguage;
}

export interface LiveVoiceSelection extends LiveVoicePreferences {
  provider: LiveProvider;
  accountId: string;
}

export type LiveVoiceDefault = LiveVoiceSelection | { disabled: true };

export function supportsLiveVoice(provider: LiveProvider, voiceId?: string) {
  if (voiceId === undefined) return true;
  // Grok resolves IDs from its account catalog when the session starts.
  if (provider === 'xai') return liveVoiceIdPattern.test(voiceId);
  return liveVoices[provider].some((voice) => voice === voiceId);
}

const language = z.enum(liveLanguages);
export const liveVoicePreferences = {
  voiceId: z.string().regex(liveVoiceIdPattern).optional(),
  language: language.optional(),
};
export const liveVoiceSelection = z.strictObject({
  provider: z.enum(liveProviders),
  accountId: z.uuid(),
  ...liveVoicePreferences,
});

const typedText = z.string().trim().min(1).max(12_000);
const liveAttachment = {
  data: z.base64().min(4).max(14_000_000),
  filename: z.string().max(255).optional(),
};
export const liveVoiceMessage = z.strictObject({
  id: z.uuid(),
  content: z.union([
    typedText,
    z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('text'), text: typedText }),
          z.strictObject({
            type: z.literal('image'),
            mediaType: z.string().regex(/^image\/(jpeg|png|gif|webp)$/),
            ...liveAttachment,
          }),
          z.strictObject({
            type: z.literal('file'),
            mediaType: z.string().regex(/^(application\/pdf|text\/plain)$/),
            ...liveAttachment,
          }),
        ]),
      )
      .min(1)
      .max(11),
  ]),
});

export type LiveVoiceEvent =
  | { type: 'audio'; data: string }
  | { type: 'interrupt' }
  | { type: 'error'; message: string }
  | { type: 'working'; active: boolean }
  | {
      type: 'transcript';
      role: 'user' | 'assistant';
      text: string;
      append?: boolean;
      atMs?: number;
    };

export type LiveVoiceInput = LiveVoiceSelection & {
  tenantId: string;
  agentName: string;
  instructions: string;
  emit(event: LiveVoiceEvent): void;
  delegate(task: string): Promise<string>;
  signal: AbortSignal;
};

export const startLiveVoice = liveVoiceSelection.extend({
  agentId: z.uuid(),
  conversationId: z.uuid().optional(),
  backend: z
    .strictObject({
      provider: chatModelProviders,
      accountId: z.uuid(),
      modelId: z.string().trim().min(1).max(200),
    })
    .optional(),
});
export type StartLiveVoice = z.infer<typeof startLiveVoice>;

export class LiveVoiceError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}
