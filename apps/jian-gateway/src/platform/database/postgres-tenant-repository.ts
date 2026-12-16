import { and, eq, isNull } from 'drizzle-orm';
import type { TenantRepository } from '#gateway/core/tenancy/ports.js';
import type { NewAgent } from '#gateway/features/agents/profile.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { tenantTokens } from '#gateway/platform/database/schema.js';
import { initializeLegacyTenantAgent } from './legacy-agents.js';

export class PostgresTenantRepository implements TenantRepository {
  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: LegacyJianDatabase;

  async ensureLocalTenant(initialAgent: NewAgent): Promise<void> {
    await this.db.transaction((transaction) =>
      initializeLegacyTenantAgent(transaction, 'local', initialAgent),
    );
  }

  async provision(tenantId: string, tokenHash: string, initialAgent: NewAgent): Promise<void> {
    await this.db.transaction(async (transaction) => {
      await initializeLegacyTenantAgent(transaction, tenantId, initialAgent);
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
