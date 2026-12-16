import { z } from 'zod';

export const healthEndpoint = {
  schema: {
    tags: ['System'],
    operationId: 'checkGatewayHealth',
    summary: 'Check gateway health',
    response: { 200: z.object({ status: z.literal('ok') }) },
  },
  handler: async () => ({ status: 'ok' as const }),
};
