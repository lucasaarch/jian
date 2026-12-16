import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FollowGatewayEvents } from '#gateway/core/events/follow-gateway-events.js';
import { sendGatewayEvents } from '#gateway/platform/http/gateway-event-stream.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { errorResponseSchema, httpError } from '#gateway/platform/http/schemas/common.js';

export class GatewayEventsController implements HttpController {
  private readonly followGatewayEvents: FollowGatewayEvents;

  constructor({ followGatewayEvents }: { followGatewayEvents: FollowGatewayEvents }) {
    this.followGatewayEvents = followGatewayEvents;
  }

  register(app: FastifyInstance): void {
    const shutdown = new AbortController();
    app.addHook('preClose', async () => shutdown.abort());

    app.withTypeProvider<ZodTypeProvider>().get(
      '/v1/events',
      {
        exposeHeadRoute: false,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Events'],
          'x-jian-desktop': 'gateway',
          operationId: 'followGatewayEvents',
          summary: 'Follow changes for the authenticated tenant',
          querystring: z.object({ includeMemories: z.literal('true').optional() }),
          headers: z.looseObject({
            'last-event-id': z
              .string()
              .optional()
              .describe('The decimal cursor from the last processed event.'),
          }),
          response: { 200: z.string(), 401: errorResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        await sendGatewayEvents(
          request,
          reply,
          this.followGatewayEvents,
          request.tenantId,
          request.headers['last-event-id'],
          shutdown.signal,
          request.query.includeMemories === 'true',
        );
      },
    );
  }
}
