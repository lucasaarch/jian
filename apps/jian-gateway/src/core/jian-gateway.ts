import * as log from '#gateway/logger.js';
import type { DatabaseConnection, JianHttpServer, PerformanceMonitor } from './ports/index.js';
import type { EnsureLocalTenantUseCase } from './tenancy/ensure-local-tenant.js';

type BackgroundService = { start(): void | Promise<void>; stop(): void | Promise<void> };

export class JianGateway {
  private shutdownPromise: Promise<void> | undefined;

  constructor({
    database,
    httpServer,
    performanceMonitor,
    ensureLocalTenant,
    tenancyMode,
    codingWorkspace,
    backgroundServices = [],
  }: {
    database: DatabaseConnection;
    httpServer: JianHttpServer;
    performanceMonitor: PerformanceMonitor;
    ensureLocalTenant: EnsureLocalTenantUseCase;
    tenancyMode: 'local' | 'cloud';
    backgroundServices?: BackgroundService[];
    codingWorkspace?: { close(): Promise<void> };
  }) {
    this.backgroundServices = backgroundServices;
    this.database = database;
    this.httpServer = httpServer;
    this.performanceMonitor = performanceMonitor;
    this.ensureLocalTenant = ensureLocalTenant;
    this.tenancyMode = tenancyMode;
    this.codingWorkspace = codingWorkspace;
  }

  private readonly backgroundServices: BackgroundService[];
  private readonly database: DatabaseConnection;
  private readonly httpServer: JianHttpServer;
  private readonly performanceMonitor: PerformanceMonitor;
  private readonly ensureLocalTenant: EnsureLocalTenantUseCase;
  private readonly tenancyMode: 'local' | 'cloud';
  private readonly codingWorkspace?: { close(): Promise<void> };

  async start(): Promise<void> {
    log.info('Starting Jian Gateway');
    await this.database.migrate();
    log.info('Database migrations are up to date');
    if (this.tenancyMode === 'local') await this.ensureLocalTenant.execute();
    await this.httpServer.start();
    for (const service of this.backgroundServices) await service.start();
    this.performanceMonitor.start();
    log.info('Jian Gateway started');
  }

  async stop(signal: NodeJS.Signals): Promise<void> {
    if (!this.shutdownPromise) {
      log.info('Stopping Jian Gateway', { signal });
      this.shutdownPromise = this.httpServer
        .stop(signal)
        .finally(async () => {
          const stops = await Promise.allSettled(
            this.backgroundServices.map(async (s) => s.stop()),
          );
          const failures = stops.filter((s) => s.status === 'rejected');
          if (failures.length)
            throw new AggregateError(
              failures.map((f) => f.reason),
              'Failed to stop background services.',
            );
        })
        .finally(() => this.performanceMonitor.stop())
        .finally(() => this.codingWorkspace?.close())
        .finally(() => this.database.close())
        .then(() => log.info('Jian Gateway stopped'));
    }

    await this.shutdownPromise;
  }
}
