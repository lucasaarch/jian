import { defaultAgent } from '#gateway/features/agents/profile.js';
import * as log from '#gateway/logger.js';
import type { TenantRepository, TenantTokenCodec } from './ports.js';
import { parseTenantId } from './tenant.js';

export interface ProvisionTenantResult {
  tenantId: string;
  token: string;
}

export interface ProvisionTenantUseCase {
  execute(tenantId: string): Promise<ProvisionTenantResult>;
}

export class ProvisionTenant implements ProvisionTenantUseCase {
  constructor({
    tenantRepository,
    tenantTokenCodec,
  }: {
    tenantRepository: TenantRepository;
    tenantTokenCodec: TenantTokenCodec;
  }) {
    this.repository = tenantRepository;
    this.tokens = tenantTokenCodec;
  }

  private readonly repository: TenantRepository;
  private readonly tokens: TenantTokenCodec;

  async execute(id: string): Promise<ProvisionTenantResult> {
    const tenantId = parseTenantId(id);
    const { token, hash } = this.tokens.generate();
    await this.repository.provision(tenantId, hash, defaultAgent);
    log.info('Tenant provisioned', { tenantId });
    return { tenantId, token };
  }
}
