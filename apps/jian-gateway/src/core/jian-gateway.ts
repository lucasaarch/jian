import type {
  DatabaseConnection,
  JianHttpServer,
  Logger,
  PerformanceMonitor,
} from './ports/index.js';
import type { EnsureLocalTenantUseCase } from './tenancy/ensure-local-tenant.js';

export class JianGateway {
  private shutdownPromise: Promise<void> | undefined;

  constructor({
    database,
    httpServer,
    performanceMonitor,
    logger,
    ensureLocalTenant,
    tenancyMode,
  }: {
    database: DatabaseConnection;
    httpServer: JianHttpServer;
    performanceMonitor: PerformanceMonitor;
    logger: Logger;
    ensureLocalTenant: EnsureLocalTenantUseCase;
    tenancyMode: 'local' | 'cloud';
  }) {
    this.database = database;
    this.httpServer = httpServer;
    this.performanceMonitor = performanceMonitor;
    this.logger = logger;
    this.ensureLocalTenant = ensureLocalTenant;
    this.tenancyMode = tenancyMode;
  }

  private readonly database: DatabaseConnection;
  private readonly httpServer: JianHttpServer;
  private readonly performanceMonitor: PerformanceMonitor;
  private readonly logger: Logger;
  private readonly ensureLocalTenant: EnsureLocalTenantUseCase;
  private readonly tenancyMode: 'local' | 'cloud';

  async start(): Promise<void> {
    this.logger.info('Starting Jian Gateway');
    await this.database.migrate();
    this.logger.info('Database migrations are up to date');
    if (this.tenancyMode === 'local') await this.ensureLocalTenant.execute();
    await this.httpServer.start();
    this.performanceMonitor.start();
    this.logger.info('Jian Gateway started');
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    if (!this.shutdownPromise) {
      this.logger.info('Stopping Jian Gateway', { signal });
      this.shutdownPromise = this.httpServer
        .stop(signal)
        .finally(() => this.performanceMonitor.stop())
        .finally(() => this.database.close())
        .then(() => this.logger.info('Jian Gateway stopped'));
    }

    await this.shutdownPromise;
  }
}
