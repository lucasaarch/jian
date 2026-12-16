/**
 * Configures the HTTP behavior shared by all Gateway routes. Features handle
 * expected domain failures and Fastify handles validation and unexpected errors here.
 */
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { DrizzleQueryError } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { config, type JianGatewayConfig } from '../config.js';
import { createCredentials, credentials } from '../credentials.js';
import { db } from '../database/default.js';
import type { JianDatabase } from '../database.js';
import { httpLogger } from '../logger.js';
import { httpError } from './contracts.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: JianDatabase;
    credentials: typeof credentials;
    tenancyMode: JianGatewayConfig['TENANCY_MODE'];
  }
}

export function createHttpServer(settings = config, query = db) {
  const loggerInstance: FastifyBaseLogger = httpLogger;
  const http = Fastify({
    loggerInstance,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
  });
  http.decorate('db', query);
  http.decorate('credentials', settings === config ? credentials : createCredentials(settings));
  http.decorate('tenancyMode', settings.TENANCY_MODE);
  http.setValidatorCompiler(validatorCompiler);
  http.setSerializerCompiler(serializerCompiler);
  http.setNotFoundHandler((_request, reply) => reply.code(404).send(httpError.notFound));
  http.setErrorHandler((error, request, reply) => {
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? error.statusCode
        : undefined;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send(httpError.invalidRequest);
    }

    // Drizzle's error text includes bound SQL values, which can contain profile instructions.
    if (error instanceof DrizzleQueryError) {
      const cause = error.cause;
      const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
      request.log.error({ code }, 'Database request failed');
    } else {
      request.log.error({ err: error }, 'Request failed');
    }
    return reply.code(500).send(httpError.internalServerError);
  });

  return http;
}
