import { defaultAgent } from '../agents/agent.js';
import type { Logger } from '../ports/index.js';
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
    logger,
  }: {
    tenantRepository: TenantRepository;
    tenantTokenCodec: TenantTokenCodec;
    logger: Logger;
  }) {
    this.repository = tenantRepository;
    this.tokens = tenantTokenCodec;
    this.logger = logger;
  }

  private readonly repository: TenantRepository;
  private readonly tokens: TenantTokenCodec;
  private readonly logger: Logger;

  async execute(id: string): Promise<ProvisionTenantResult> {
    const tenantId = parseTenantId(id);
    const { token, hash } = this.tokens.generate();
    await this.repository.provision(tenantId, hash, defaultAgent);
    this.logger.info('Tenant provisioned', { tenantId });
    return { tenantId, token };
  }
}
