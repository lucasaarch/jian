import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GATEWAY_CATALOG_LIMIT,
  type ReadGatewayCatalog,
} from '#gateway/core/catalog/read-gateway-catalog.js';
import { providerKinds } from '#gateway/core/providers/provider.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { errorResponseSchema, httpError } from '#gateway/platform/http/schemas/common.js';

const catalogResponse = z.object({
  agents: z.object({
    items: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string(),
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
  private readonly readGatewayCatalog: Pick<ReadGatewayCatalog, 'execute'>;

  constructor({ readGatewayCatalog }: { readGatewayCatalog: Pick<ReadGatewayCatalog, 'execute'> }) {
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
