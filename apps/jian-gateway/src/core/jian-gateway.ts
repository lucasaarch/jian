import type { DatabaseConnection, JianHttpServer, Logger } from './ports/index.js';

export class JianGateway {
  private shutdownPromise: Promise<void> | undefined;

  constructor(
    private readonly database: DatabaseConnection,
    private readonly httpServer: JianHttpServer,
    private readonly logger: Logger,
  ) {}

  async start(): Promise<void> {
    this.logger.info('Starting Jian Gateway');
    await this.database.migrate();
    this.logger.info('Database migrations are up to date');
    await this.httpServer.start();
    this.logger.info('Jian Gateway started');
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    if (!this.shutdownPromise) {
      this.logger.info('Stopping Jian Gateway', { signal });
      this.shutdownPromise = this.httpServer
        .stop(signal)
        .finally(() => this.database.close())
        .then(() => this.logger.info('Jian Gateway stopped'));
    }

    await this.shutdownPromise;
  }
}
