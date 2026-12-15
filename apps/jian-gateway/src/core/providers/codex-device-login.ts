import { setTimeout as delay } from 'node:timers/promises';
import type { CodexDeviceAuthenticator, ProviderRepository } from './ports.js';
import { InvalidProviderConnectionError, type ProviderAccount } from './provider.js';

export interface CodexDeviceLoginStarted {
  loginId: string;
  verificationUrl: string;
  userCode: string;
}

export interface CodexDeviceLoginStatus {
  status: 'pending' | 'connected' | 'failed';
  account?: ProviderAccount;
  error?: string;
}

const MAX_LOGIN_RECORDS = 64;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
const RESULT_TTL_MS = 5 * 60_000;
export const DEVICE_LOGIN_RETENTION_MS = LOGIN_TIMEOUT_MS + RESULT_TTL_MS;

export class CodexDeviceLoginCapacityError extends Error {
  constructor() {
    super('Too many device logins are active. Try again shortly.');
    this.name = 'CodexDeviceLoginCapacityError';
  }
}

type LoginState = {
  tenantId: string;
  accountId?: string;
  intervalSeconds: number;
  expiresAt: number;
  status: CodexDeviceLoginStatus;
};

export class CodexDeviceLogin {
  constructor({
    codexDeviceAuthenticator,
    providerRepository,
  }: {
    codexDeviceAuthenticator: CodexDeviceAuthenticator;
    providerRepository: ProviderRepository;
  }) {
    this.authenticator = codexDeviceAuthenticator;
    this.providers = providerRepository;
  }

  private readonly authenticator: CodexDeviceAuthenticator;
  private readonly providers: ProviderRepository;
  private readonly logins = new Map<string, LoginState>();

  private starting = 0;

  async start(
    tenantId: string,
    accountId?: string,
    signal?: AbortSignal,
  ): Promise<CodexDeviceLoginStarted> {
    if (accountId) {
      const account = await this.providers.find(tenantId, accountId);
      if (account?.provider !== 'openai' || account.mode !== 'subscription') {
        throw new InvalidProviderConnectionError(
          'Select a connected ChatGPT subscription account to reconnect.',
        );
      }
    }
    if (this.logins.size + this.starting >= MAX_LOGIN_RECORDS) {
      throw new CodexDeviceLoginCapacityError();
    }
    // Reserve capacity before awaiting the device request.
    this.starting += 1;
    try {
      signal?.throwIfAborted();
      const challenge = await this.authenticator.start();
      if (signal?.aborted) {
        this.authenticator.forget(challenge.loginId);
        signal.throwIfAborted();
      }
      this.logins.set(challenge.loginId, {
        tenantId,
        ...(accountId ? { accountId } : {}),
        intervalSeconds: challenge.intervalSeconds,
        expiresAt: Date.now() + LOGIN_TIMEOUT_MS,
        status: { status: 'pending' },
      });
      void this.pollUntilComplete(challenge.loginId, tenantId, signal);
      return {
        loginId: challenge.loginId,
        verificationUrl: challenge.verificationUrl,
        userCode: challenge.userCode,
      };
    } finally {
      this.starting -= 1;
    }
  }

  status(tenantId: string, loginId: string): CodexDeviceLoginStatus | null {
    const login = this.logins.get(loginId);
    return login?.tenantId === tenantId ? login.status : null;
  }

  private async pollUntilComplete(
    loginId: string,
    tenantId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const login = this.logins.get(loginId);
    if (!login) return;
    try {
      while (Date.now() < login.expiresAt) {
        await delay(
          Math.min(login.intervalSeconds * 1000, login.expiresAt - Date.now()),
          undefined,
          { ref: false, signal },
        );
        if (Date.now() >= login.expiresAt) break;
        const credential = await this.authenticator.poll(loginId);
        signal?.throwIfAborted();
        if (!credential) continue;
        const account = login.accountId
          ? await this.providers.update(tenantId, login.accountId, { credential })
          : await this.providers.connect({
              tenantId,
              provider: 'openai',
              mode: 'subscription',
              credentialKind: 'subscription-token',
              credential,
              label: 'ChatGPT',
            });
        if (!account) throw new Error('The provider account no longer exists.');
        login.status = { status: 'connected', account };
        return;
      }
      login.status = { status: 'failed', error: 'The login expired. Start again.' };
    } catch {
      login.status = { status: 'failed', error: 'The login could not be completed. Try again.' };
    } finally {
      this.authenticator.forget(loginId);
      // The client may poll for the final result after the upstream challenge is released.
      setTimeout(() => this.logins.delete(loginId), RESULT_TTL_MS).unref();
    }
  }
}
