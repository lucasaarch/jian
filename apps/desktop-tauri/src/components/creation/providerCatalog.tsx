import type { ProviderAccountSummary } from '@jian/protocol';
import { Server } from 'lucide-react';
import { hasLogo, ProviderLogo } from '../ProviderLogo';

export interface ProviderChoice {
  id: string;
  name: string;
}

export const providerChoices: ProviderChoice[] = [
  {
    id: 'anthropic',
    name: 'Anthropic / Claude',
  },
  {
    id: 'openai',
    name: 'OpenAI / Codex',
  },
  { id: 'google', name: 'Gemini' },
  { id: 'openrouter', name: 'OpenRouter' },
  { id: 'groq', name: 'Groq' },
  { id: 'xai', name: 'xAI' },
  { id: 'ollama', name: 'Ollama' },
  { id: 'openai-compatible', name: 'Custom server' },
];

const modes: Record<string, string> = { api: 'API key', subscription: 'Subscription' };

/** How an account signs in, as a person says it. */
export const signsInWith = (mode: string) => modes[mode] ?? mode;

/** Whether someone named the account: the gateway calls one nobody named as its provider. */
export const isNamed = ({ label, provider }: ProviderAccountSummary) => label !== provider;

/** What an account is called: by how it signs in, where nobody named it. */
export const accountName = (account: ProviderAccountSummary) =>
  isNamed(account) ? account.label : signsInWith(account.mode);

export function ProviderMark({ kind }: { kind: string }) {
  return hasLogo(kind) ? (
    <ProviderLogo kind={kind} size={28} />
  ) : (
    <Server size={25} strokeWidth={1.8} aria-hidden="true" />
  );
}
