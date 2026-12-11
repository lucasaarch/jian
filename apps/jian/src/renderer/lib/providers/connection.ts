import type { ProviderChoice } from './catalog';

export type ConnectionMode = 'api' | 'subscription' | 'chatgpt';
const api = { value: 'api', label: 'API key' } as const;
const anthropicModes: { value: ConnectionMode; label: string }[] = [
  api,
  { value: 'subscription', label: 'Claude plan' },
];
const codexModes: { value: ConnectionMode; label: string }[] = [
  api,
  { value: 'chatgpt', label: 'ChatGPT account' },
];

export function connectionHint(openai: boolean, mode: ConnectionMode) {
  if (openai) {
    return mode === 'chatgpt'
      ? 'Sign in with ChatGPT to use Codex. No API key is needed.'
      : 'Use an OpenAI API key. OpenAI bills API usage separately from a ChatGPT plan.';
  }
  return mode === 'subscription'
    ? 'Use your Claude plan with a setup token from Claude Code.'
    : 'Use an Anthropic API key. Anthropic bills API usage separately from a Claude plan.';
}

export function credentialLabel(provider: ProviderChoice, mode: ConnectionMode) {
  if (provider.id === 'anthropic') {
    return mode === 'subscription' ? 'Claude setup token' : 'Anthropic API key';
  }
  if (provider.id === 'replicate') return 'Replicate API token';
  if (provider.id === 'openai') return 'OpenAI API key';
  if (provider.id === 'openai-compatible' || provider.id === 'groq') return 'API key';
  return `${provider.name} API key`;
}

export function connectionModes(provider: ProviderChoice) {
  return provider.id === 'openai'
    ? codexModes
    : provider.id === 'anthropic'
      ? anthropicModes
      : null;
}
