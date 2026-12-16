/** Known language-specific voice IDs shared by settings validation and speech generation. */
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
