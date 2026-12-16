import type { ChatProviderKind as ProviderKind } from '#gateway/core/providers/provider.js';
import type { ModelSummary, ProviderModelGateway } from './ports.js';

export class ListProviderModels {
  constructor({ providerModelGateway }: { providerModelGateway: ProviderModelGateway }) {
    this.gateway = providerModelGateway;
  }

  private readonly gateway: ProviderModelGateway;

  execute(tenantId: string, provider: ProviderKind, accountId?: string): Promise<ModelSummary[]> {
    return this.gateway.listModels(tenantId, provider, accountId);
  }
}
