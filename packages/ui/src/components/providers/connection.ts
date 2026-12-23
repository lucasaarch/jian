import type { NewProvider, Provider, ProviderModelList } from '../../lib/api';
import { date } from '../../lib/format';
import type { providers } from './catalog';

export type ProviderEntry = (typeof providers)[number];

/**
 * What runs use of one vendor: its active account, and for OpenAI the active ChatGPT sign-in,
 * a provider of the same kind beside it. Revoked ones are history.
 */
export function connectionOf(connected: Provider[], kind: string) {
  const live = connected.filter((provider) => provider.kind === kind && !provider.revokedAt);

  return {
    configured: live.find((provider) => provider.authMode !== 'codex'),
    codex: live.find((provider) => provider.authMode === 'codex'),
  };
}

/** Why a provider's model list may be out of date, or nothing while it is current. */
export function staleLine(list: ProviderModelList | undefined) {
  if (!list?.stale) return undefined;

  return `${list.models.length ? `List from ${date(list.fetchedAt)}. ` : ''}${list.reason ?? 'The model list could not be refreshed.'}`;
}

/** What the credential of a vendor is called where it is entered. */
export function secretLabel(entry: ProviderEntry) {
  if (entry.kind === 'openai' || entry.kind === 'groq') return 'API key';

  return `${entry.name} credential`;
}

/** What becomes of what is entered: it replaces a key from the host, and is never shown again. */
export function secretHint(environment: Provider | undefined) {
  if (environment?.apiKeyEnv) {
    return `Currently ${environment.apiKeyEnv}. What you save here replaces it.`;
  }

  return 'What you save here is never shown again.';
}

/**
 * The account to add from what the owner entered, or what is missing. It joins the vendor's
 * other accounts and becomes the active one.
 */
export function providerRequest(
  entry: ProviderEntry,
  form: { secret: string; credential: string; label?: string; baseURL?: string },
): { error: string } | { input: NewProvider } {
  const secret = form.secret.trim();
  const label = form.label?.trim();
  const server = entry.kind === 'ollama' || entry.kind === 'openai-compatible';
  const baseURL = form.baseURL?.trim();
  if (
    server &&
    (!baseURL ||
      !URL.canParse(baseURL) ||
      !/^https?:\/\//i.test(baseURL) ||
      new URL(baseURL).username ||
      new URL(baseURL).password)
  )
    return { error: 'Enter an HTTP or HTTPS server URL without credentials.' };
  if (!secret && !server) return { error: `Enter the ${entry.name} credential.` };

  return {
    input: {
      name: entry.name,
      kind: entry.kind,
      ...(secret ? { secret } : {}),
      ...(server && baseURL ? { baseURL } : {}),
      ...(entry.kind === 'anthropic'
        ? { credential: form.credential as 'key' | 'subscription' }
        : {}),
      ...(label ? { label } : {}),
    },
  };
}
