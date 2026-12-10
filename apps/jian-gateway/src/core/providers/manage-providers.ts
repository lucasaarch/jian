import type { ProviderRepository } from './ports.js';
import type { ProviderAccount } from './provider.js';
import { InvalidProviderConnectionError, validateReconnectCredential } from './provider.js';

export class ManageProviders {
  constructor({ providerRepository }: { providerRepository: ProviderRepository }) {
    this.repository = providerRepository;
  }

  private readonly repository: ProviderRepository;

  list(tenantId: string): Promise<ProviderAccount[]> {
    return this.repository.list(tenantId);
  }

  async update(
    tenantId: string,
    providerId: string,
    changes: { label?: string; credential?: string },
  ): Promise<ProviderAccount | null> {
    const normalized: { label?: string; credential?: string } = {};
    if (changes.label !== undefined) {
      const label = changes.label.trim();
      if (
        !label ||
        label.length > 60 ||
        [...label].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      ) {
        throw new InvalidProviderConnectionError(
          'Label must be 1 to 60 characters and contain no control characters.',
        );
      }
      normalized.label = label;
    }
    if (changes.credential !== undefined) {
      const current = await this.repository.find(tenantId, providerId);
      if (!current) return null;
      normalized.credential = validateReconnectCredential(
        current.provider,
        current.mode,
        changes.credential,
      );
    }
    return this.repository.update(tenantId, providerId, normalized);
  }

  activate(tenantId: string, providerId: string): Promise<ProviderAccount | null> {
    return this.repository.activate(tenantId, providerId);
  }

  revoke(tenantId: string, providerId: string): Promise<boolean> {
    return this.repository.revoke(tenantId, providerId);
  }
}
