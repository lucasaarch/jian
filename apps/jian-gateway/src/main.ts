import { asClass, asValue, createContainer, InjectionMode, Lifetime } from 'awilix';
import { GracefulShutdown } from './core/graceful-shutdown.js';
import { JianGateway } from './core/jian-gateway.js';
import { config } from './platform/config/config.js';
import { PostgresDatabase } from './platform/database/postgres-database.js';
import { JianHttpServer } from './platform/http/jian-http-server.js';
import { JianLogger } from './platform/logging/jian-logger.js';

const container = createContainer({ injectionMode: InjectionMode.PROXY });

container.register({
  config: asValue(config),
  logger: asClass(JianLogger).setLifetime(Lifetime.SINGLETON),
  database: asClass(PostgresDatabase).setLifetime(Lifetime.SINGLETON),
  httpServer: asClass(JianHttpServer).setLifetime(Lifetime.SINGLETON),
  jianGateway: asClass(JianGateway).setLifetime(Lifetime.SINGLETON),
});

const gateway = container.resolve<JianGateway>('jianGateway');
const logger = container.resolve<JianLogger>('logger');
const gracefulShutdown = new GracefulShutdown(gateway, logger);
gracefulShutdown.install();

try {
  await gateway.start();
} catch (error) {
  logger.error('Failed to start Jian Gateway', { err: error });
  await gracefulShutdown.shutdown('SIGTERM');
  await container.dispose();
  process.exitCode = 1;
}
