import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const healthResponse = z.object({ status: z.literal('ok') });

export function registerHealthRoutes(app: FastifyInstance): void {
  app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().get(
    '/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Check gateway health',
        response: { 200: healthResponse },
      },
    },
    async () => ({ status: 'ok' as const }),
  );
}
