import type { TenantRepository } from './ports.js';

export interface EnsureLocalTenantUseCase {
  execute(): Promise<void>;
}

export class EnsureLocalTenant implements EnsureLocalTenantUseCase {
  constructor(private readonly repository: TenantRepository) {}

  execute(): Promise<void> {
    return this.repository.ensureLocalTenant();
  }
}
