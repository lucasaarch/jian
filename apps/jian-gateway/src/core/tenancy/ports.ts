export interface TenantRepository {
  ensureLocalTenant(): Promise<void>;
  provision(tenantId: string, tokenHash: string): Promise<void>;
  findTenantByTokenHash(tokenHash: string): Promise<string | null>;
}

export interface TenantTokenCodec {
  generate(): { token: string; hash: string };
  hash(token: string): string;
}
