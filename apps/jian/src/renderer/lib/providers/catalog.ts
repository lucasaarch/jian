import type { ConnectProviderData, ListProvidersResponse } from '@jian/protocol';

export type ProviderKind = ConnectProviderData['body']['provider'];
export type ProviderAccount = ListProvidersResponse[number];

export interface ProviderChoice {
  id: ProviderKind;
  name: string;
  defaultAccountLabel: string;
}

export const providerChoices = [
  { id: 'anthropic', name: 'Anthropic / Claude', defaultAccountLabel: 'Anthropic' },
  { id: 'openai', name: 'OpenAI / Codex', defaultAccountLabel: 'OpenAI' },
  { id: 'google', name: 'Gemini', defaultAccountLabel: 'Gemini' },
  { id: 'openrouter', name: 'OpenRouter', defaultAccountLabel: 'OpenRouter' },
  { id: 'groq', name: 'Groq', defaultAccountLabel: 'Groq' },
  { id: 'xai', name: 'xAI', defaultAccountLabel: 'xAI' },
  {
    id: 'openai-compatible',
    name: 'Custom server',
    defaultAccountLabel: 'OpenAI-compatible server',
  },
] as const satisfies readonly ProviderChoice[];

export const imageOnlyProviderChoices = [
  { id: 'replicate', name: 'Replicate', defaultAccountLabel: 'Replicate' },
] as const satisfies readonly ProviderChoice[];

export function accountName(choice: ProviderChoice, account: ProviderAccount) {
  if (account.label !== choice.defaultAccountLabel) return account.label;
  return account.mode === 'subscription' ? 'Subscription' : 'API key';
}

export const webSearchProviderChoices = [
  { value: 'tavily', label: 'Tavily' },
  { value: 'brave', label: 'Brave Search' },
] as const;
