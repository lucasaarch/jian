import { defaultAgent } from '#gateway/features/agents.js';
import type { TenantRepository } from './ports.js';

export interface EnsureLocalTenantUseCase {
  execute(): Promise<void>;
}

export class EnsureLocalTenant implements EnsureLocalTenantUseCase {
  constructor({ tenantRepository }: { tenantRepository: TenantRepository }) {
    this.repository = tenantRepository;
  }

  private readonly repository: TenantRepository;

  execute(): Promise<void> {
    return this.repository.ensureLocalTenant(defaultAgent);
  }
}
