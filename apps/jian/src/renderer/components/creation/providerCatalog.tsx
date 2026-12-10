import type { ConnectProviderData, ListProvidersResponse } from '@jian/protocol';
import { Server } from 'lucide-react';
import { ProviderLogo } from '../ProviderLogo';

type ProviderKind = ConnectProviderData['body']['provider'];
type ProviderAccount = ListProvidersResponse[number];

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

export function accountName(choice: ProviderChoice, account: ProviderAccount) {
  if (account.label !== choice.defaultAccountLabel) return account.label;
  return account.mode === 'subscription' ? 'Subscription' : 'API key';
}

export function ProviderMark({ kind }: { kind: ProviderKind }) {
  return kind === 'openai-compatible' ? (
    <Server size={25} strokeWidth={1.8} aria-hidden="true" />
  ) : (
    <ProviderLogo kind={kind} size={28} />
  );
}
