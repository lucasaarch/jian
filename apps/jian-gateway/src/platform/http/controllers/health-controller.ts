import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HttpController } from '#gateway/platform/http/http-controller.js';

const healthResponse = z.object({ status: z.literal('ok') });

export class HealthController implements HttpController {
  register(app: FastifyInstance): void {
    app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().get(
      '/health',
      {
        schema: {
          tags: ['System'],
          operationId: 'checkGatewayHealth',
          summary: 'Check gateway health',
          response: { 200: healthResponse },
        },
      },
      async () => ({ status: 'ok' as const }),
    );
  }
}
