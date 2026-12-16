import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import type {
  GatewayCatalog,
  GatewayCatalogRepository,
} from '#gateway/core/catalog/read-gateway-catalog.js';
import { providerKinds } from '#gateway/core/providers/provider.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { agents, providers } from '#gateway/platform/database/schema.js';
import { toProviderAccountSummary } from './postgres-provider-repository.js';

export class PostgresGatewayCatalogRepository implements GatewayCatalogRepository {
  private readonly db: LegacyJianDatabase;

  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  async read(tenantId: string, limit: number): Promise<GatewayCatalog> {
    const agentScope = eq(agents.tenantId, tenantId);
    const providerScope = and(
      eq(providers.tenantId, tenantId),
      isNull(providers.revokedAt),
      inArray(providers.kind, providerKinds),
    );

    // Read totals and capped rows from one snapshot, with each row query selecting only metadata.
    return this.db.transaction(
      async (tx) => {
        const [agentCount] = await tx.select({ total: count() }).from(agents).where(agentScope);
        const agentRows = await tx
          .select({
            id: agents.id,
            name: agents.name,
            archivedAt: agents.archivedAt,
          })
          .from(agents)
          .where(agentScope)
          .orderBy(asc(agents.createdAt), asc(agents.id))
          .limit(limit);
        const [providerCount] = await tx
          .select({ total: count() })
          .from(providers)
          .where(providerScope);
        const providerRows = await tx
          .select({
            id: providers.id,
            kind: providers.kind,
            authMode: providers.authMode,
            credential: providers.credential,
            name: providers.name,
            label: providers.label,
            active: providers.active,
          })
          .from(providers)
          .where(providerScope)
          .orderBy(asc(providers.createdAt), asc(providers.id))
          .limit(limit);

        return {
          agents: {
            total: agentCount?.total ?? 0,
            items: agentRows.map((row) => ({
              id: row.id,
              name: row.name,
              archived: row.archivedAt !== null,
            })),
          },
          providers: {
            total: providerCount?.total ?? 0,
            items: providerRows.map(toProviderAccountSummary),
          },
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
