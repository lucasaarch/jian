import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CodexDeviceAuthenticator } from '#gateway/core/providers/ports.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';

const AUTH_ORIGIN = 'https://auth.openai.com';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const challengeSchema = z.object({
  user_code: z.string().min(1),
  device_auth_id: z.string().min(1),
  interval: z.coerce.number().int().min(3).max(30).default(5),
});
const approvalSchema = z.object({
  authorization_code: z.string().min(1),
  code_verifier: z.string().min(1),
});
const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
});

interface PendingLogin {
  deviceAuthId: string;
  userCode: string;
}

export class CodexDeviceAuthenticatorAdapter implements CodexDeviceAuthenticator {
  private readonly pending = new Map<string, PendingLogin>();

  async start() {
    const response = await boundedFetch(`${AUTH_ORIGIN}/api/accounts/deviceauth/usercode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: CLIENT_ID }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('OpenAI device sign-in could not start.');
    }
    const challenge = challengeSchema.parse(await response.json());
    const loginId = randomUUID();
    this.pending.set(loginId, {
      deviceAuthId: challenge.device_auth_id,
      userCode: challenge.user_code,
    });
    return {
      loginId,
      verificationUrl: `${AUTH_ORIGIN}/codex/device`,
      userCode: challenge.user_code,
      intervalSeconds: challenge.interval,
    };
  }

  async poll(loginId: string): Promise<string | null> {
    const login = this.pending.get(loginId);
    if (!login) throw new Error('OpenAI device sign-in has expired.');
    const response = await boundedFetch(`${AUTH_ORIGIN}/api/accounts/deviceauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_auth_id: login.deviceAuthId, user_code: login.userCode }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 403 || response.status === 404) return null;
      throw new Error('OpenAI refused the device sign-in.');
    }
    const approval = approvalSchema.parse(await response.json());
    const exchanged = await boundedFetch(`${AUTH_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: approval.authorization_code,
        redirect_uri: `${AUTH_ORIGIN}/deviceauth/callback`,
        client_id: CLIENT_ID,
        code_verifier: approval.code_verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!exchanged.ok) {
      void exchanged.body?.cancel().catch(() => {});
      throw new Error('OpenAI token exchange failed.');
    }
    return JSON.stringify(tokensSchema.parse(await exchanged.json()));
  }

  forget(loginId: string): void {
    this.pending.delete(loginId);
  }
}
