import swagger from '@fastify/swagger';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import scalar from '@scalar/fastify-api-reference';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { JianHttpServer as JianHttpServerPort } from '#gateway/core/ports/index.js';
import type { ResolveTenantUseCase } from '#gateway/core/tenancy/resolve-tenant.js';
import { httpError } from '#gateway/http/contracts.js';
import { httpLogger } from '#gateway/logger.js';
import type { RedisShards } from '#gateway/platform/redis/shards.js';
import type { HttpController } from './http-controller.js';
import { registerReplicaRouting } from './replica-routing.js';
import { gatewayEventSchema } from './schemas/events.js';
import { llmStreamEventSchema } from './schemas/llm.js';
import { registerTenantContext } from './tenant-context.js';

export class JianHttpServer implements JianHttpServerPort {
  private readonly app: FastifyInstance;
  private configuration: Promise<void> | undefined;
  address: string | undefined;
  private closePromise: Promise<void> | undefined;
  private drain?: () => Promise<void>;

  constructor({
    config,
    controllers,
    shards,
    resolveTenant,
  }: {
    config: JianGatewayConfig;
    shards?: RedisShards;
    controllers: readonly HttpController[];
    resolveTenant: ResolveTenantUseCase;
  }) {
    this.shards = shards;
    this.controllers = controllers;
    this.config = config;
    this.resolveTenant = resolveTenant;
    const loggerInstance: FastifyBaseLogger = httpLogger;
    this.app = Fastify({
      loggerInstance,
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

  private readonly shards: RedisShards | undefined;
  private readonly config: JianGatewayConfig;
  private readonly controllers: readonly HttpController[];
  private readonly resolveTenant: ResolveTenantUseCase;

  async start(): Promise<void> {
    await this.configure();
    this.address = await this.app.listen({ host: this.config.HOST, port: this.config.PORT });
    this.app.log.info(`Jian Gateway listening on ${this.address}`);
  }

  async openapi() {
    await this.configure();
    await this.app.ready();
    return this.app.swagger();
  }

  private configure(): Promise<void> {
    this.configuration ??= this.registerRoutes();
    return this.configuration;
  }

  private async registerRoutes(): Promise<void> {
    await this.app.register(swagger, {
      openapi: {
        openapi: '3.1.0',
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
      transformObject(document) {
        if ('swaggerObject' in document) return document.swaggerObject;
        const { openapiObject } = document;
        openapiObject.components ??= {};
        openapiObject.components.schemas ??= {};
        Object.assign(openapiObject.components.schemas, {
          GatewayEvent: z.toJSONSchema(gatewayEventSchema),
          LlmStreamEvent: z.toJSONSchema(llmStreamEventSchema),
        });
        const events = openapiObject.paths?.['/v1/events']?.get?.responses?.['200'];
        if (events && 'content' in events) {
          events.description =
            'Server-sent events. Each data frame carries a GatewayEvent and its cursor as the SSE id.';
          events.content = { 'text/event-stream': { schema: { type: 'string' } } };
        }
        for (const [path, route] of Object.entries(openapiObject.paths ?? {})) {
          if (!path.startsWith('/v1/llm/') || !path.endsWith('/stream')) continue;
          const success = route?.post?.responses?.['200'];
          if (!success || !('content' in success)) continue;
          success.description = 'Server-sent events. Each data frame carries a LlmStreamEvent.';
          success.content = { 'text/event-stream': { schema: { type: 'string' } } };
        }
        return openapiObject;
      },
    });
    registerTenantContext(this.app, {
      mode: this.config.TENANCY_MODE,
      resolveTenant: this.resolveTenant,
      beforeParsing: Boolean(this.shards),
      localAccessToken: this.config.JIAN_LOCAL_ACCESS_TOKEN,
    });
    this.drain = registerReplicaRouting(this.app, this.shards);
    for (const controller of this.controllers) controller.register(this.app);
    await this.app.register(scalar, { routePrefix: '/reference' });
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    this.app.log.info({ signal }, 'Shutting down Jian Gateway');
    this.closePromise ??= this.close();
    await this.closePromise;
  }
  private async close(): Promise<void> {
    await this.drain?.();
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
