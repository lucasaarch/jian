import type { ProviderRepository } from './ports.js';
import type { ProviderAccount } from './provider.js';
import { type ConnectProviderCommand, validateProviderConnection } from './provider.js';

export interface ConnectProviderUseCase {
  execute(command: ConnectProviderCommand): Promise<ProviderAccount>;
}

export class ConnectProvider implements ConnectProviderUseCase {
  constructor({ providerRepository }: { providerRepository: ProviderRepository }) {
    this.repository = providerRepository;
  }

  private readonly repository: ProviderRepository;

  execute(command: ConnectProviderCommand): Promise<ProviderAccount> {
    const input = validateProviderConnection(command);
    const credentialKind = input.mode === 'api' ? 'api-key' : 'subscription-token';
    const labels = {
      openai: 'OpenAI',
      anthropic: 'Anthropic',
      google: 'Gemini',
      openrouter: 'OpenRouter',
      groq: 'Groq',
      xai: 'xAI',
      replicate: 'Replicate',
      'openai-compatible': 'OpenAI-compatible server',
    } as const;
    return this.repository.connect({
      ...input,
      credentialKind,
      label: input.label ?? labels[input.provider],
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    });
  }
}
