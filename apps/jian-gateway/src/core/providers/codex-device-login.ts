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

  async start(tenantId: string, accountId?: string): Promise<CodexDeviceLoginStarted> {
    if (accountId) {
      const account = await this.providers.find(tenantId, accountId);
      if (account?.provider !== 'openai' || account.mode !== 'subscription') {
        throw new InvalidProviderConnectionError(
          'Select a connected ChatGPT subscription account to reconnect.',
        );
      }
    }
    const challenge = await this.authenticator.start();
    this.logins.set(challenge.loginId, {
      tenantId,
      ...(accountId ? { accountId } : {}),
      intervalSeconds: challenge.intervalSeconds,
      expiresAt: Date.now() + 15 * 60_000,
      status: { status: 'pending' },
    });
    void this.pollUntilComplete(challenge.loginId, tenantId);
    return {
      loginId: challenge.loginId,
      verificationUrl: challenge.verificationUrl,
      userCode: challenge.userCode,
    };
  }

  status(tenantId: string, loginId: string): CodexDeviceLoginStatus | null {
    const login = this.logins.get(loginId);
    return login?.tenantId === tenantId ? login.status : null;
  }

  private async pollUntilComplete(loginId: string, tenantId: string): Promise<void> {
    const login = this.logins.get(loginId);
    if (!login) return;
    try {
      while (Date.now() < login.expiresAt) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, login.intervalSeconds * 1000);
          timer.unref();
        });
        const credential = await this.authenticator.poll(loginId);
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
        this.authenticator.forget(loginId);
        return;
      }
      login.status = { status: 'failed', error: 'The login expired. Start again.' };
    } catch {
      login.status = { status: 'failed', error: 'The login could not be completed. Try again.' };
    } finally {
      if (login.status.status !== 'pending') this.authenticator.forget(loginId);
    }
  }
}
