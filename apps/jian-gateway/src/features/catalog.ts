/** Supplies Desktop's workspace catalog from tenant-scoped agent and provider metadata. */
import { asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { JianDatabase } from '#gateway/database.js';
import { providerSummary } from '#gateway/features/providers/accounts.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/routes.js';
import { agents, providers } from '#gateway/schema.js';

const catalogLimit = 200;
const schema = {
  operationId: 'getGatewayCatalog',
  summary: 'Read a capped catalog of agent and provider metadata',
  'x-jian-desktop-head': true,
  response: {
    200: z.object({
      agents: z.object({
        items: z
          .array(z.object({ id: z.uuid(), name: z.string(), archived: z.boolean() }))
          .max(catalogLimit),
        total: z.number().int().nonnegative(),
      }),
      providers: z.object({
        items: z.array(providerSummary).max(catalogLimit),
        total: z.number().int().nonnegative(),
      }),
    }),
    401: errorResponseSchema,
  },
};

export function createCatalogEndpoint(db: JianDatabase) {
  const handler: RouteHandler<typeof schema> = async (request, reply) => {
    const { tenantId } = request;
    if (!tenantId) return reply.code(401).send(httpError.unauthorized);

    // Count and page from the same snapshot so a concurrent insert cannot make the
    // returned item count exceed the total.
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
          .limit(catalogLimit);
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
          .limit(catalogLimit);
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
  };
  return { schema, handler };
}
