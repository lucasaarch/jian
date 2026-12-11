import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { imageProviders } from '../../../core/images/image-models.js';
import {
  type GatewayDefaults,
  InvalidGatewayDefaultError,
} from '../../../core/settings/gateway-defaults.js';
import { webSearchProviders } from '../../../core/web-search/web-search.js';
import type { HttpController } from '../http-controller.js';
import { httpError, tenantRouteErrorResponses } from '../schemas/common.js';
import { providerKind } from '../schemas/llm.js';

const path = '/v1/settings/defaults';
const defaults = z.strictObject({
  conversationModel: z
    .strictObject({
      provider: providerKind,
      accountId: z.uuid(),
      modelId: z.string().trim().min(1).max(200),
    })
    .nullable(),
  webSearchProvider: z.enum(webSearchProviders).nullable(),
  audioAccountId: z.uuid().nullable(),
  imageGenerationModel: z
    .strictObject({
      provider: z.enum(imageProviders),
      accountId: z.uuid(),
      modelId: z.string().trim().min(1).max(200),
    })
    .nullable(),
});
const schema = {
  tags: ['Settings'],
  security: [{ bearerAuth: [] }],
  response: { 200: defaults, ...tenantRouteErrorResponses },
};

export class GatewayDefaultsController implements HttpController {
  private readonly gatewayDefaults: GatewayDefaults;

  constructor({ gatewayDefaults }: { gatewayDefaults: GatewayDefaults }) {
    this.gatewayDefaults = gatewayDefaults;
  }

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      path,
      { schema: { ...schema, operationId: 'getGatewayDefaults', summary: 'Read tenant defaults' } },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.gatewayDefaults.read(request.tenantId);
      },
    );
    routes.patch(
      path,
      {
        bodyLimit: 2048,
        schema: {
          ...schema,
          operationId: 'updateGatewayDefaults',
          summary: 'Update tenant defaults',
          body: defaults.partial(),
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.gatewayDefaults.update(request.tenantId, request.body);
        } catch (error) {
          if (error instanceof InvalidGatewayDefaultError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );
  }
}
