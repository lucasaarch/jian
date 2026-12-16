/**
 * Composes the running Gateway. The HTTP server grants access to the health check and Agents.
 * Each agent request resolves its tenant before any profile handler runs. Route metadata
 * lives in routes.ts, with profile storage and handlers in agents.ts.
 *
 * Construction registers routes without connecting to other services. Startup prepares
 * PostgreSQL before listening, then advertises the listener if sharding is configured.
 * Shutdown drains HTTP before closing the database owned by this app.
 */
import swagger from '@fastify/swagger';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import { DrizzleQueryError } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import type { JianGatewayConfig } from './config.js';
import { createDatabase, type Database } from './database.js';
import { createAgentEndpoints, createAgents } from './features/agents.js';
import { prepareLocalTenant, registerTenantAccess } from './features/tenants.js';
import { httpLogger, info } from './logger.js';
import { registerReplicas } from './replicas.js';
import { httpError, registerAppRoutes } from './routes.js';

/**
 * Tests can borrow an existing migrated database. Only the app that creates a database owns
 * its shutdown, so serving a fixture through a second HTTP listener cannot close its pool.
 */
export function createJianApp(config: JianGatewayConfig, suppliedDatabase?: Database) {
  const database = suppliedDatabase ?? createDatabase(config);
  const loggerInstance: FastifyBaseLogger = httpLogger;
  const http = Fastify({
    loggerInstance,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
  });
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

  registerTenantAccess(http, config);
  const replicas = registerReplicas(http, config);

  http.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Jian Gateway API', version: '0.1.0' },
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    },
    transform: jsonSchemaTransform,
  });
  http.after(() => {
    registerAppRoutes(http, {
      health: async () => ({ status: 'ok' as const }),
      agents: createAgentEndpoints(createAgents(database.db)),
    });
  });

  let starting: Promise<string> | undefined;
  let stopping: Promise<void> | undefined;

  async function start() {
    info('Starting Jian Gateway');
    await database.migrate();
    if (config.TENANCY_MODE === 'local') await prepareLocalTenant(database.db);

    const address = await http.listen({ host: config.HOST, port: config.PORT });
    try {
      await replicas?.start();
    } catch (error) {
      await http.close();
      throw error;
    }
    info('Jian Gateway started', { address });
    return address;
  }

  async function stop(signal: NodeJS.Signals) {
    await starting?.catch(() => {});
    info('Stopping Jian Gateway', { signal });

    try {
      await replicas?.drain();
      await http.close();
    } finally {
      if (!suppliedDatabase) await database.close();
    }

    info('Jian Gateway stopped');
  }

  return {
    database,
    start() {
      if (stopping) return Promise.reject(new Error('The Jian Gateway is closing.'));
      starting ??= start();
      return starting;
    },
    stop(signal: NodeJS.Signals) {
      stopping ??= stop(signal);
      return stopping;
    },
    async openapi() {
      await http.ready();
      return http.swagger();
    },
  };
}
