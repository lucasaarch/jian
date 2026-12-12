const languageNames = new Intl.DisplayNames('en', { type: 'language' });

export function spokenLanguageOptions(codes: readonly string[], automatic?: string) {
  const options = codes
    .map((value) => ({ value, label: languageNames.of(value) ?? value }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (automatic !== undefined) options.unshift({ value: automatic, label: 'Automatic' });
  return options;
}

export function voiceSelectOptions(
  voices: readonly { id: string; label: string }[],
  savedVoice?: string,
) {
  const options = [...new Map(voices.map(({ id, label }) => [id, { value: id, label }])).values()];
  if (savedVoice && !options.some(({ value }) => value === savedVoice))
    options.unshift({ value: savedVoice, label: savedVoice });
  return options;
}
