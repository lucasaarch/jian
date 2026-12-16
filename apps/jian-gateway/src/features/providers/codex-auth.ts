/** Shared ChatGPT token shape, refresh exchange, and account headers. */
import { z } from 'zod';
import { providerJson } from './transport.js';

export const codexAuthOrigin = 'https://auth.openai.com';
export const codexClientId = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const codexOriginator = 'jian';

export const codexTokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
});

const nextTokens = codexTokens.partial({ refresh_token: true });
const codexClaims = z.object({
  'https://api.openai.com/auth': z.object({
    chatgpt_account_id: z.string().min(1),
    chatgpt_data_residency: z.string().optional(),
  }),
});

/** Parse the account identifiers shared by model discovery and inference requests. */
export function codexAccountHeaders(token: string) {
  try {
    const claims = codexClaims.parse(
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')),
    )['https://api.openai.com/auth'];
    return {
      'ChatGPT-Account-ID': claims.chatgpt_account_id,
      ...(claims.chatgpt_data_residency
        ? { 'x-openai-internal-codex-residency': claims.chatgpt_data_residency }
        : {}),
    };
  } catch {
    throw new Error('ChatGPT sign-in must be renewed before sending a message.');
  }
}

export function exchangeCodexToken(body: URLSearchParams, signal?: AbortSignal) {
  body.set('client_id', codexClientId);
  return providerJson(new URL('/oauth/token', codexAuthOrigin), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal,
  });
}

function tokenExpiresAt(token: string) {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
    );
    return z.object({ exp: z.number() }).parse(payload).exp * 1000;
  } catch {
    return 0;
  }
}

/** Call while holding the provider account lock so rotated refresh tokens are persisted once. */
export async function refreshCodexCredential(value: string, signal?: AbortSignal) {
  const stored = codexTokens.parse(JSON.parse(value));
  if (tokenExpiresAt(stored.access_token) > Date.now() + 120_000) {
    return { accessToken: stored.access_token };
  }

  const refreshed = nextTokens.parse(
    await exchangeCodexToken(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: stored.refresh_token,
      }),
      signal,
    ),
  );
  return {
    accessToken: refreshed.access_token,
    next: JSON.stringify({
      access_token: refreshed.access_token,
      refresh_token: refreshed.refresh_token ?? stored.refresh_token,
    }),
  };
}
