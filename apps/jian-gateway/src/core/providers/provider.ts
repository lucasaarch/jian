export const chatProviderKinds = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'groq',
  'xai',
  'openai-compatible',
] as const;
export type ChatProviderKind = (typeof chatProviderKinds)[number];
export const providerKinds = [...chatProviderKinds, 'replicate'] as const;
export type ProviderKind = (typeof providerKinds)[number];
export type ProviderMode = 'api' | 'subscription';
export type ProviderCredentialKind = 'api-key' | 'subscription-token';

export interface ProviderAccountSummary {
  id: string;
  provider: ProviderKind;
  mode: ProviderMode;
  label: string;
  active: boolean;
}

export interface ProviderAccount extends ProviderAccountSummary {
  credentialKind: ProviderCredentialKind;
  createdAt: string;
  baseUrl: string | null;
}

export interface ConnectProviderCommand {
  tenantId: string;
  provider: ProviderKind;
  mode: ProviderMode;
  credential: string;
  label?: string;
  baseUrl?: string;
}

export class InvalidProviderConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidProviderConnectionError';
  }
}

export function validateProviderConnection(
  command: ConnectProviderCommand,
): ConnectProviderCommand {
  const credential = command.credential.trim();
  const label = command.label?.trim();
  if (credential.length < 8 || credential.length > 16_384) {
    throw new InvalidProviderConnectionError('Credential must be between 8 and 16384 characters.');
  }
  if (label !== undefined && (label.length === 0 || label.length > 60)) {
    throw new InvalidProviderConnectionError('Label must be between 1 and 60 characters.');
  }
  const baseUrl = command.baseUrl?.trim().replace(/\/+$/, '');
  if (command.provider === 'openai-compatible') {
    if (!baseUrl || baseUrl.length > 500) {
      throw new InvalidProviderConnectionError('A valid base URL is required for this provider.');
    }
    try {
      const url = new URL(baseUrl);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    } catch {
      throw new InvalidProviderConnectionError('Base URL must be a valid HTTP or HTTPS URL.');
    }
  }
  if (command.provider !== 'openai' && command.provider !== 'anthropic' && command.mode !== 'api') {
    throw new InvalidProviderConnectionError(
      'Subscription sign-in is not available for this provider.',
    );
  }
  if (command.provider === 'openai' && command.mode === 'subscription') {
    throw new InvalidProviderConnectionError(
      'Connect ChatGPT subscription through device sign-in.',
    );
  }
  if (
    command.provider === 'anthropic' &&
    command.mode === 'subscription' &&
    !credential.startsWith('sk-ant-oat')
  ) {
    throw new InvalidProviderConnectionError(
      'Claude subscription requires a Claude Code setup token.',
    );
  }
  if (
    command.provider === 'anthropic' &&
    command.mode === 'api' &&
    !credential.startsWith('sk-ant-api')
  ) {
    throw new InvalidProviderConnectionError(
      'Claude API connection requires an Anthropic API key.',
    );
  }
  return { ...command, credential, ...(label ? { label } : {}), ...(baseUrl ? { baseUrl } : {}) };
}

export function validateReconnectCredential(
  provider: ProviderKind,
  mode: ProviderMode,
  credential: string,
): string {
  const value = credential.trim();
  if (value.length < 8 || value.length > 16_384) {
    throw new InvalidProviderConnectionError('Credential must be between 8 and 16384 characters.');
  }
  if (provider === 'anthropic' && mode === 'api' && !value.startsWith('sk-ant-api')) {
    throw new InvalidProviderConnectionError(
      'Claude API connection requires an Anthropic API key.',
    );
  }
  if (provider === 'anthropic' && mode === 'subscription' && !value.startsWith('sk-ant-oat')) {
    throw new InvalidProviderConnectionError(
      'Claude subscription requires a Claude Code setup token.',
    );
  }
  if (provider === 'openai' && mode === 'subscription') {
    try {
      const tokens = JSON.parse(value) as { access_token?: unknown; refresh_token?: unknown };
      if (typeof tokens.access_token !== 'string' || typeof tokens.refresh_token !== 'string')
        throw new Error();
    } catch {
      throw new InvalidProviderConnectionError('ChatGPT sign-in returned an invalid token set.');
    }
  }
  return value;
}
