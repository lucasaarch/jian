import swagger from '@fastify/swagger';
import scalar from '@scalar/fastify-api-reference';
import Fastify, { type FastifyInstance } from 'fastify';
import type { JianHttpServer as JianHttpServerPort } from '../../core/ports/index.js';
import type { JianGatewayConfig } from '../config/config.js';
import { pinoOptions } from '../logging/jian-logger.js';
import { registerHealthRoutes } from './routes/health.js';

export class JianHttpServer implements JianHttpServerPort {
  private readonly app: FastifyInstance;
  private closePromise: Promise<void> | undefined;

  constructor({ config }: { config: JianGatewayConfig }) {
    this.config = { host: config.HOST, port: config.PORT };
    this.app = Fastify({ logger: pinoOptions(config), trustProxy: false });

    this.app.setNotFoundHandler((_request, reply) => {
      return reply.code(404).send({ error: 'Not found' });
    });

    this.app.setErrorHandler((error, request, reply) => {
      request.log.error({ err: error }, 'Request failed');
      return reply.code(500).send({ error: 'Internal server error' });
    });
  }

  private readonly config: { host: string; port: number };

  async start(): Promise<void> {
    await this.app.register(swagger, {
      openapi: {
        info: {
          title: 'Jian Gateway API',
          version: '0.1.0',
        },
      },
    });
    registerHealthRoutes(this.app);
    await this.app.register(scalar, { routePrefix: '/reference' });
    await this.app.listen({ host: this.config.host, port: this.config.port });
    this.app.log.info(`Jian Gateway listening on http://${this.config.host}:${this.config.port}`);
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    this.app.log.info({ signal }, 'Shutting down Jian Gateway');
    this.closePromise ??= this.app.close();
    await this.closePromise;
  }
}
