import type { NewAgent } from '#gateway/features/agents/profile.js';

export interface TenantRepository {
  /** Initializes an empty local workspace once, before it can accept requests. */
  ensureLocalTenant(initialAgent: NewAgent): Promise<void>;
  /** Atomically revokes the tenant's current credential and stores its replacement. */
  provision(tenantId: string, tokenHash: string, initialAgent: NewAgent): Promise<void>;
  findTenantByTokenHash(tokenHash: string): Promise<string | null>;
}

export interface TenantTokenCodec {
  generate(): { token: string; hash: string };
  hash(token: string): string;
}
