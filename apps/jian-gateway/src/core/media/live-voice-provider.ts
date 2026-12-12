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
