/** Read a capped, tenant-scoped snapshot of agent and provider metadata. */
import { asc, count, eq } from 'drizzle-orm';
import type { JianDatabase } from '#gateway/database/default.js';
import { agents, providers } from '#gateway/schema.js';

export const GATEWAY_CATALOG_LIMIT = 200;

/** Count and page from one snapshot so concurrent inserts cannot make a page exceed its total. */
export async function readGatewayCatalog(db: JianDatabase, tenantId: string) {
  return db.transaction(
    async (tx) => {
      const agentItems = await tx
        .select({
          id: agents.id,
          name: agents.name,
          archivedAt: agents.archivedAt,
        })
        .from(agents)
        .where(eq(agents.tenantId, tenantId))
        .orderBy(asc(agents.createdAt), asc(agents.id))
        .limit(GATEWAY_CATALOG_LIMIT);
      const [agentTotal] = await tx
        .select({ count: count() })
        .from(agents)
        .where(eq(agents.tenantId, tenantId));
      const providerItems = await tx
        .select({
          id: providers.id,
          provider: providers.kind,
          mode: providers.mode,
          label: providers.label,
          active: providers.active,
        })
        .from(providers)
        .where(eq(providers.tenantId, tenantId))
        .orderBy(asc(providers.createdAt), asc(providers.id))
        .limit(GATEWAY_CATALOG_LIMIT);
      const [providerTotal] = await tx
        .select({ count: count() })
        .from(providers)
        .where(eq(providers.tenantId, tenantId));

      return {
        agents: {
          items: agentItems.map(({ id, name, archivedAt }) => ({
            id,
            name,
            archived: archivedAt !== null,
          })),
          total: agentTotal?.count ?? 0,
        },
        providers: { items: providerItems, total: providerTotal?.count ?? 0 },
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
