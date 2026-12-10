import { and, eq, isNull } from 'drizzle-orm';
import type { NewAgent } from '../../core/agents/agent.js';
import type { TenantRepository } from '../../core/tenancy/ports.js';
import { insertAgent } from './postgres-agent-repository.js';
import type { JianDatabase } from './postgres-database.js';
import { agents, tenants, tenantTokens } from './schema.js';

export class PostgresTenantRepository implements TenantRepository {
  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: JianDatabase;

  async ensureLocalTenant(initialAgent: NewAgent): Promise<void> {
    await this.db.transaction((transaction) =>
      initializeTenant(transaction, 'local', initialAgent),
    );
  }

  async provision(tenantId: string, tokenHash: string, initialAgent: NewAgent): Promise<void> {
    await this.db.transaction(async (transaction) => {
      await initializeTenant(transaction, tenantId, initialAgent);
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

async function initializeTenant(
  transaction: Pick<JianDatabase, 'insert' | 'select' | 'update'>,
  tenantId: string,
  initialAgent: NewAgent,
): Promise<void> {
  await transaction.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
  // Serialize first-run setup and credential rotation for this tenant through commit.
  const [tenant] = await transaction
    .select({ agentSetupComplete: tenants.agentSetupComplete })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('update');
  if (!tenant) throw new Error('The tenant could not be initialized.');
  if (tenant.agentSetupComplete) return;

  const [existingAgent] = await transaction
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .limit(1);
  if (!existingAgent) await insertAgent(transaction, tenantId, initialAgent);

  // Keep the result separate from the agent, which the owner can rename or delete.
  await transaction
    .update(tenants)
    .set({ agentSetupComplete: true })
    .where(eq(tenants.id, tenantId));
}
