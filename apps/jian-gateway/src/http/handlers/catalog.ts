/** Desktop catalog endpoint for tenant-scoped agent and provider metadata. */
import { z } from 'zod';
import { GATEWAY_CATALOG_LIMIT, readGatewayCatalog } from '#gateway/features/catalog/snapshot.js';
import { providerSummary } from '#gateway/features/providers/accounts.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/http/contracts.js';

const schema = {
  operationId: 'getGatewayCatalog',
  summary: 'Read a capped catalog of agent and provider metadata',
  'x-jian-desktop-head': true,
  response: {
    200: z.object({
      agents: z.object({
        items: z
          .array(z.object({ id: z.uuid(), name: z.string(), archived: z.boolean() }))
          .max(GATEWAY_CATALOG_LIMIT),
        total: z.number().int().nonnegative(),
      }),
      providers: z.object({
        items: z.array(providerSummary).max(GATEWAY_CATALOG_LIMIT),
        total: z.number().int().nonnegative(),
      }),
    }),
    401: errorResponseSchema,
  },
};

const handler: RouteHandler<typeof schema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return readGatewayCatalog(request.server.db, request.tenantId);
};

export const catalogEndpoint = { schema, handler };
