import { and, eq, isNull } from 'drizzle-orm';
import type { TenantRepository } from '../../core/tenancy/ports.js';
import type { JianDatabase } from './postgres-database.js';
import { tenants, tenantTokens } from './schema.js';

export class PostgresTenantRepository implements TenantRepository {
  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: JianDatabase;

  async ensureLocalTenant(): Promise<void> {
    await this.db.insert(tenants).values({ id: 'local' }).onConflictDoNothing();
  }

  async provision(tenantId: string, tokenHash: string): Promise<void> {
    await this.db.transaction(async (transaction) => {
      await transaction.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
      await transaction.insert(tenantTokens).values({ tenantId, tokenHash }).onConflictDoNothing();

      const [stored] = await transaction
        .select({ tenantId: tenantTokens.tenantId })
        .from(tenantTokens)
        .where(eq(tenantTokens.tokenHash, tokenHash));
      if (stored?.tenantId !== tenantId) {
        throw new Error('The generated tenant token is already assigned to another tenant.');
      }
    });
  }

  async findTenantByTokenHash(tokenHash: string): Promise<string | null> {
    const [token] = await this.db
      .select({ tenantId: tenantTokens.tenantId })
      .from(tenantTokens)
      .where(and(eq(tenantTokens.tokenHash, tokenHash), isNull(tenantTokens.revokedAt)))
      .limit(1);

    if (!token) return null;
    return token.tenantId;
  }
}
