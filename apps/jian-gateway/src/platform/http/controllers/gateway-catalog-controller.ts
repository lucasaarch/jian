import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agentRoles } from '../../../core/agents/agent.js';
import {
  GATEWAY_CATALOG_LIMIT,
  type ReadGatewayCatalog,
} from '../../../core/catalog/read-gateway-catalog.js';
import { providerKinds } from '../../../core/providers/provider.js';
import type { HttpController } from '../http-controller.js';
import { errorResponseSchema, httpError } from '../schemas/common.js';

const catalogResponse = z.object({
  agents: z.object({
    items: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          role: z.enum(agentRoles).nullable(),
          archived: z.boolean(),
        }),
      )
      .max(GATEWAY_CATALOG_LIMIT),
    total: z.number().int().nonnegative(),
  }),
  providers: z.object({
    items: z
      .array(
        z.object({
          id: z.uuid(),
          provider: z.enum(providerKinds),
          mode: z.enum(['api', 'subscription']),
          label: z.string(),
          active: z.boolean(),
        }),
      )
      .max(GATEWAY_CATALOG_LIMIT),
    total: z.number().int().nonnegative(),
  }),
});

export class GatewayCatalogController implements HttpController {
  private readonly readGatewayCatalog: ReadGatewayCatalog;

  constructor({ readGatewayCatalog }: { readGatewayCatalog: ReadGatewayCatalog }) {
    this.readGatewayCatalog = readGatewayCatalog;
  }

  register(app: FastifyInstance): void {
    app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().get(
      '/v1/catalog',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Catalog'],
          'x-jian-desktop': 'gateway',
          'x-jian-desktop-head': true,
          operationId: 'getGatewayCatalog',
          summary: 'Read a capped catalog of agent and provider metadata',
          response: { 200: catalogResponse, 401: errorResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.readGatewayCatalog.execute(request.tenantId);
      },
    );
  }
}
