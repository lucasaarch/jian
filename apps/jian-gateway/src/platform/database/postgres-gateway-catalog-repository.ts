import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import type { AgentRole } from '../../core/agents/agent.js';
import type {
  GatewayCatalog,
  GatewayCatalogRepository,
} from '../../core/catalog/read-gateway-catalog.js';
import { providerKinds } from '../../core/providers/provider.js';
import type { JianDatabase } from './postgres-database.js';
import { toProviderAccountSummary } from './postgres-provider-repository.js';
import { agents, providers } from './schema.js';

export class PostgresGatewayCatalogRepository implements GatewayCatalogRepository {
  private readonly db: JianDatabase;

  constructor({ database }: { database: { db: JianDatabase } }) {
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
            role: agents.role,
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
              role: row.role as AgentRole | null,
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
