import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { InvalidProviderError, providerResponse } from '#gateway/features/providers/accounts.js';
import {
  createDeviceLogins,
  type DeviceLoginOperations,
  LoginCapacityError,
} from '#gateway/features/providers/device-login.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/http/contracts.js';

declare module 'fastify' {
  interface FastifyInstance {
    deviceLogins: DeviceLoginOperations;
  }
}

const startSchema = {
  operationId: 'startCodexLogin',
  summary: 'Start ChatGPT subscription sign-in',
  body: z.object({ accountId: z.uuid().optional() }).default({}),
  response: {
    200: z.object({ loginId: z.uuid(), verificationUrl: z.url(), userCode: z.string() }),
    400: errorResponseSchema,
    401: errorResponseSchema,
    429: errorResponseSchema,
    502: errorResponseSchema,
  },
};

const statusSchema = {
  operationId: 'getCodexLogin',
  summary: 'Read ChatGPT subscription sign-in status',
  params: z.object({ id: z.uuid() }),
  response: {
    200: z.object({
      status: z.enum(['pending', 'connected', 'failed']),
      account: providerResponse.optional(),
      error: z.string().optional(),
    }),
    401: errorResponseSchema,
    404: errorResponseSchema,
  },
};

/** Install this app's polling state on its Fastify instance. */
export function registerDeviceLogins(server: FastifyInstance) {
  server.decorate('deviceLogins', createDeviceLogins(server.db, server.credentials));
}

const start: RouteHandler<typeof startSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

  try {
    return await request.server.deviceLogins.begin(request.tenantId, request.body.accountId);
  } catch (error) {
    if (error instanceof LoginCapacityError) {
      return reply
        .code(429)
        .send({ error: 'Too many device logins are active. Try again shortly.' });
    }
    if (error instanceof InvalidProviderError)
      return reply.code(400).send({ error: error.message });
    request.log.warn('ChatGPT device login could not start');
    return reply.code(502).send({ error: 'ChatGPT device sign-in could not start.' });
  }
};

const status: RouteHandler<typeof statusSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return (
    (await request.server.deviceLogins.status(request.tenantId, request.params.id)) ??
    reply.code(404).send(httpError.notFound)
  );
};

export const deviceLoginEndpoints = {
  startCodexLogin: { schema: startSchema, handler: start },
  getCodexLogin: { schema: statusSchema, handler: status },
};
