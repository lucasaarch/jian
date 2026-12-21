/** Shared request metadata, error responses and handler types for the Gateway HTTP API. */
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type {
  ContextConfigDefault,
  FastifySchema,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RouteGenericInterface,
  RouteOptions,
} from 'fastify';
import { z } from 'zod';

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string | null;
  }

  interface FastifyContextConfig {
    tenantProvisioning?: boolean;
    publicAccess?: boolean;
    useReplicaLease?: boolean;
  }
}

export const errorResponseSchema = z.object({ error: z.string() });
export const tenantRouteErrorResponses = {
  400: errorResponseSchema,
  401: errorResponseSchema,
} as const;

export const httpError = {
  unauthorized: { error: 'Unauthorized' },
  invalidRequest: { error: 'Invalid request' },
  notFound: { error: 'Not found' },
  replicaUnavailable: { error: 'The gateway replica is unavailable.' },
  internalServerError: { error: 'Internal server error' },
} as const;

export type ZodRoute<Schema extends FastifySchema> = RouteOptions<
  RawServerDefault,
  RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>,
  RouteGenericInterface,
  ContextConfigDefault,
  Schema,
  ZodTypeProvider
>;

/**
 * The handler contract shared with feature modules. Its concrete schema determines which
 * request fields the handler receives and which payloads it can send for each status code.
 */
export type RouteHandler<Schema extends FastifySchema> = ZodRoute<Schema>['handler'];
