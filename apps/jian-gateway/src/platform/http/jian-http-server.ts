import swagger from '@fastify/swagger';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import scalar from '@scalar/fastify-api-reference';
import Fastify, { type FastifyInstance } from 'fastify';
import type { CreateAgentUseCase } from '../../core/agents/create-agent.js';
import type { JianHttpServer as JianHttpServerPort } from '../../core/ports/index.js';
import type { ProvisionTenantUseCase } from '../../core/tenancy/provision-tenant.js';
import type { ResolveTenantUseCase } from '../../core/tenancy/resolve-tenant.js';
import type { JianGatewayConfig } from '../config/config.js';
import { pinoOptions } from '../logging/jian-logger.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerTenantProvisioningRoute } from './routes/tenant-provisioning.js';
import { httpError } from './schemas/common.js';
import { registerTenantContext } from './tenant-context.js';

export class JianHttpServer implements JianHttpServerPort {
  private readonly app: FastifyInstance;
  private closePromise: Promise<void> | undefined;

  constructor({
    config,
    createAgent,
    resolveTenant,
    provisionTenant,
  }: {
    config: JianGatewayConfig;
    createAgent: CreateAgentUseCase;
    resolveTenant: ResolveTenantUseCase;
    provisionTenant: ProvisionTenantUseCase;
  }) {
    this.createAgent = createAgent;
    this.config = config;
    this.resolveTenant = resolveTenant;
    this.provisionTenant = provisionTenant;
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
  private readonly createAgent: CreateAgentUseCase;
  private readonly resolveTenant: ResolveTenantUseCase;
  private readonly provisionTenant: ProvisionTenantUseCase;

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
    registerHealthRoutes(this.app);
    registerAgentRoutes(this.app, this.createAgent);
    if (this.config.TENANCY_MODE === 'cloud') {
      const provisioningToken = this.config.CLOUD_PROVISIONING_TOKEN;
      if (!provisioningToken) {
        throw new Error('CLOUD_PROVISIONING_TOKEN is required when TENANCY_MODE is cloud.');
      }
      registerTenantProvisioningRoute(this.app, this.provisionTenant, provisioningToken);
    }
    await this.app.register(scalar, { routePrefix: '/reference' });
    await this.app.listen({ host: this.config.HOST, port: this.config.PORT });
    this.app.log.info(`Jian Gateway listening on http://${this.config.HOST}:${this.config.PORT}`);
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    this.app.log.info({ signal }, 'Shutting down Jian Gateway');
    this.closePromise ??= this.app.close();
    await this.closePromise;
  }
}
