import type {
  ProviderAccount,
  ProviderCredentialKind,
  ProviderKind,
  ProviderMode,
} from './provider.js';

export interface ProviderRepository {
  connect(input: {
    tenantId: string;
    provider: ProviderKind;
    mode: ProviderMode;
    credentialKind: ProviderCredentialKind;
    credential: string;
    label: string;
    baseUrl?: string;
  }): Promise<ProviderAccount>;
  list(tenantId: string): Promise<ProviderAccount[]>;
  find(tenantId: string, providerId: string): Promise<ProviderAccount | null>;
  update(
    tenantId: string,
    providerId: string,
    changes: { label?: string; credential?: string },
  ): Promise<ProviderAccount | null>;
  activate(tenantId: string, providerId: string): Promise<ProviderAccount | null>;
  revoke(tenantId: string, providerId: string): Promise<boolean>;
}

export interface CodexDeviceAuthenticator {
  start(): Promise<{
    loginId: string;
    verificationUrl: string;
    userCode: string;
    intervalSeconds: number;
  }>;
  poll(loginId: string): Promise<string | null>;
  forget(loginId: string): void;
}
