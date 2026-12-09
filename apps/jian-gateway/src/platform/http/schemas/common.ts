import { z } from 'zod';

export const errorResponseSchema = z.object({ error: z.string() });

export const tenantRouteErrorResponses = {
  400: errorResponseSchema,
  401: errorResponseSchema,
} as const;

export const httpError = {
  unauthorized: { error: 'Unauthorized' },
  invalidRequest: { error: 'Invalid request' },
  notFound: { error: 'Not found' },
  internalServerError: { error: 'Internal server error' },
} as const;
