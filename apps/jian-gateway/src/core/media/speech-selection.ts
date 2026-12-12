export const speechProviders = ['google', 'groq', 'openai', 'openrouter', 'xai'] as const;
export const transcriptionProviders = speechProviders;
export type SpeechProvider = (typeof speechProviders)[number];

export interface SpeechSelection {
  provider: SpeechProvider;
  accountId: string;
  voiceId: string;
  language?: string;
}

export const defaultSpeechVoices: Record<SpeechProvider, string> = {
  google: 'Kore',
  groq: 'hannah',
  openai: 'marin',
  openrouter: 'eve',
  xai: 'eve',
};

export const groqSpeechVoices = [
  ...['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'].map((id) => ({
    id,
    language: 'en',
  })),
  ...['abdullah', 'fahad', 'sultan', 'lulwa', 'noura', 'aisha'].map((id) => ({
    id,
    language: 'ar-SA',
  })),
];

export function speechLanguageName(language: string) {
  return new Intl.DisplayNames('en', { type: 'language' }).of(language) ?? language;
}
