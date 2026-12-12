import type { ListProvidersResponse } from '@jian/protocol';
import type { LiveVoiceProvider } from '../../api/live-voice';

export const liveProviderLabels = {
  openai: 'GPT-Live',
  xai: 'Grok Voice',
  google: 'Gemini Live',
} satisfies Record<LiveVoiceProvider, string>;

function isLiveProvider(provider: string): provider is LiveVoiceProvider {
  return Object.hasOwn(liveProviderLabels, provider);
}

export function availableLiveAccounts(accounts: ListProvidersResponse | undefined) {
  return (accounts ?? []).flatMap(({ id, provider, active, mode, label }) =>
    active && mode === 'api' && isLiveProvider(provider) ? [{ id, provider, label }] : [],
  );
}
