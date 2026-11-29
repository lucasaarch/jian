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
  { id: 'openai-compatible', name: 'Custom OpenAI-compatible server' },
];

export function ProviderMark({ kind }: { kind: string }) {
  return hasLogo(kind) ? (
    <ProviderLogo kind={kind} size={28} />
  ) : (
    <Server size={25} strokeWidth={1.8} aria-hidden="true" />
  );
}
