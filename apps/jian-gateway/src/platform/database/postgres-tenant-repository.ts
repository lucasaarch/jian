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
      // A tenant has one usable credential; retries rotate it instead of accumulating valid keys.
      await transaction
        .update(tenantTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(tenantTokens.tenantId, tenantId), isNull(tenantTokens.revokedAt)));
      await transaction.insert(tenantTokens).values({ tenantId, tokenHash });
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
