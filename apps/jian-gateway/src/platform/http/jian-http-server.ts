import swagger from '@fastify/swagger';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import scalar from '@scalar/fastify-api-reference';
import Fastify, { type FastifyInstance } from 'fastify';
import type { JianHttpServer as JianHttpServerPort } from '../../core/ports/index.js';
import type { ResolveTenantUseCase } from '../../core/tenancy/resolve-tenant.js';
import type { JianGatewayConfig } from '../config/config.js';
import { pinoOptions } from '../logging/jian-logger.js';
import type { HttpController } from './http-controller.js';
import { httpError } from './schemas/common.js';
import { registerTenantContext } from './tenant-context.js';

export class JianHttpServer implements JianHttpServerPort {
  private readonly app: FastifyInstance;
  private closePromise: Promise<void> | undefined;

  constructor({
    config,
    controllers,
    resolveTenant,
  }: {
    config: JianGatewayConfig;
    controllers: readonly HttpController[];
    resolveTenant: ResolveTenantUseCase;
  }) {
    this.controllers = controllers;
    this.config = config;
    this.resolveTenant = resolveTenant;
    this.app = Fastify({
      logger: pinoOptions(config),
      logController: new Fastify.LogController({ disableRequestLogging: true }),
      trustProxy: false,
    });
    this.app.setValidatorCompiler(validatorCompiler);
    this.app.setSerializerCompiler(serializerCompiler);

    this.app.setNotFoundHandler((_request, reply) => {
      return reply.code(404).send(httpError.notFound);
    });

    this.app.setErrorHandler((error, request, reply) => {
      request.log.error({ err: error }, 'Request failed');
      const statusCode =
        typeof error === 'object' &&
        error !== null &&
        'statusCode' in error &&
        typeof error.statusCode === 'number'
          ? error.statusCode
          : undefined;
      if (statusCode && statusCode >= 400 && statusCode < 500) {
        return reply.code(statusCode).send(httpError.invalidRequest);
      }
      return reply.code(500).send(httpError.internalServerError);
    });
  }

  private readonly config: JianGatewayConfig;
  private readonly controllers: readonly HttpController[];
  private readonly resolveTenant: ResolveTenantUseCase;

  async start(): Promise<void> {
    await this.app.register(swagger, {
      openapi: {
        info: {
          title: 'Jian Gateway API',
          version: '0.1.0',
        },
        components: {
          securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer' },
          },
        },
      },
      transform: jsonSchemaTransform,
    });
    registerTenantContext(this.app, {
      mode: this.config.TENANCY_MODE,
      resolveTenant: this.resolveTenant,
    });
    for (const controller of this.controllers) controller.register(this.app);
    await this.app.register(scalar, { routePrefix: '/reference' });
    await this.app.listen({ host: this.config.HOST, port: this.config.PORT });
    this.app.log.info(`Jian Gateway listening on http://${this.config.HOST}:${this.config.PORT}`);
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    this.app.log.info({ signal }, 'Shutting down Jian Gateway');
    this.closePromise ??= this.close();
    await this.closePromise;
  }
  private async close(): Promise<void> {
    // Some clients open a replacement keep-alive socket as they abort an SSE request.
    // Bound how long those sockets can delay shutdown after Fastify starts closing.
    const closeSockets = setTimeout(() => this.app.server.closeAllConnections(), 5_000);
    closeSockets.unref();
    try {
      await this.app.close();
    } finally {
      clearTimeout(closeSockets);
    }
  }
}
