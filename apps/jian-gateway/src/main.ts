import { asClass, asValue, createContainer, InjectionMode, Lifetime } from 'awilix';
import { CreateAgent } from './core/agents/create-agent.js';
import { GracefulShutdown } from './core/graceful-shutdown.js';
import { JianGateway } from './core/jian-gateway.js';
import { EnsureLocalTenant } from './core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from './core/tenancy/provision-tenant.js';
import { ResolveTenant } from './core/tenancy/resolve-tenant.js';
import { config } from './platform/config/config.js';
import { PostgresAgentRepository } from './platform/database/postgres-agent-repository.js';
import { PostgresDatabase } from './platform/database/postgres-database.js';
import { PostgresTenantRepository } from './platform/database/postgres-tenant-repository.js';
import { JianHttpServer } from './platform/http/jian-http-server.js';
import { JianLogger } from './platform/logging/jian-logger.js';
import { JianTenantTokenCodec } from './platform/tenancy/jian-tenant-token-codec.js';

const container = createContainer({ injectionMode: InjectionMode.PROXY });

container.register({
  config: asValue(config),
  logger: asClass(JianLogger).setLifetime(Lifetime.SINGLETON),
  database: asClass(PostgresDatabase).setLifetime(Lifetime.SINGLETON),
  tenantRepository: asClass(PostgresTenantRepository).setLifetime(Lifetime.SINGLETON),
  tenantTokenCodec: asClass(JianTenantTokenCodec).setLifetime(Lifetime.SINGLETON),
  ensureLocalTenant: asClass(EnsureLocalTenant).setLifetime(Lifetime.SINGLETON),
  provisionTenant: asClass(ProvisionTenant).setLifetime(Lifetime.SINGLETON),
  resolveTenant: asClass(ResolveTenant).setLifetime(Lifetime.SINGLETON),
  tenancyMode: asValue(config.TENANCY_MODE),
  agentRepository: asClass(PostgresAgentRepository).setLifetime(Lifetime.SINGLETON),
  createAgent: asClass(CreateAgent).setLifetime(Lifetime.SINGLETON),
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
