import type { ProviderAccountSummary } from '#gateway/core/providers/provider.js';
import type { Agent } from '#gateway/features/agents/profile.js';

export const GATEWAY_CATALOG_LIMIT = 200;

export type AgentCatalogItem = Pick<Agent, 'id' | 'name' | 'archived'>;

export interface GatewayCatalog {
  agents: { items: AgentCatalogItem[]; total: number };
  providers: { items: ProviderAccountSummary[]; total: number };
}

export interface GatewayCatalogRepository {
  read(tenantId: string, limit: number): Promise<GatewayCatalog>;
}

export class ReadGatewayCatalog {
  private readonly gatewayCatalogRepository: GatewayCatalogRepository;

  constructor({
    gatewayCatalogRepository,
  }: { gatewayCatalogRepository: GatewayCatalogRepository }) {
    this.gatewayCatalogRepository = gatewayCatalogRepository;
  }

  execute(tenantId: string): Promise<GatewayCatalog> {
    return this.gatewayCatalogRepository.read(tenantId, GATEWAY_CATALOG_LIMIT);
  }
}
