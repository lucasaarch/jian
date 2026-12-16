import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AutonomyConflictError,
  AutonomyNotFoundError,
  type AutonomyStore,
  controlActionSchema,
  conversationControlSchema,
} from '#gateway/core/autonomy/store.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const path = '/v1/agents/:agentId/conversations/:conversationId/control';
const schema = {
  tags: ['Conversations'],
  security: [{ bearerAuth: [] }],
  'x-jian-desktop': 'gateway',
  params: z.object({ agentId: z.uuid(), conversationId: z.uuid() }),
  response: {
    ...tenantRouteErrorResponses,
    200: conversationControlSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
  },
} as const;

export class AutonomyController implements HttpController {
  private readonly autonomyStore: AutonomyStore;

  constructor({ autonomyStore }: { autonomyStore: AutonomyStore }) {
    this.autonomyStore = autonomyStore;
  }

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();

    routes.get(
      path,
      {
        schema: {
          ...schema,
          operationId: 'readConversationControl',
          summary: 'Read conversation control',
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.autonomyStore.read({ tenantId: request.tenantId, ...request.params });
        } catch (error) {
          if (error instanceof AutonomyNotFoundError)
            return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.post(
      path,
      {
        schema: {
          ...schema,
          operationId: 'updateConversationControl',
          summary: 'Update conversation control',
          body: controlActionSchema,
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.autonomyStore.update(
            { tenantId: request.tenantId, ...request.params },
            request.body,
          );
        } catch (error) {
          if (error instanceof AutonomyNotFoundError)
            return reply.code(404).send(httpError.notFound);
          if (error instanceof AutonomyConflictError)
            return reply.code(409).send({ error: error.message });
          throw error;
        }
      },
    );
  }
}
