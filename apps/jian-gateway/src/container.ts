import { asClass, asFunction, asValue, createContainer, InjectionMode, Lifetime } from 'awilix';
import { CreateAgent } from './core/agents/create-agent.js';
import { DeleteAgent } from './core/agents/delete-agent.js';
import { ReadAgents } from './core/agents/read-agents.js';
import { UpdateAgent } from './core/agents/update-agent.js';
import { JianGateway } from './core/jian-gateway.js';
import { EnsureLocalTenant } from './core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from './core/tenancy/provision-tenant.js';
import { ResolveTenant } from './core/tenancy/resolve-tenant.js';
import type { JianGatewayConfig } from './platform/config/config.js';
import { PostgresAgentRepository } from './platform/database/postgres-agent-repository.js';
import { PostgresDatabase } from './platform/database/postgres-database.js';
import { PostgresTenantRepository } from './platform/database/postgres-tenant-repository.js';
import { AgentsController } from './platform/http/controllers/agents-controller.js';
import { HealthController } from './platform/http/controllers/health-controller.js';
import { TenantProvisioningController } from './platform/http/controllers/tenant-provisioning-controller.js';
import { JianHttpServer } from './platform/http/jian-http-server.js';
import { JianLogger } from './platform/logging/jian-logger.js';
import { JianPerformanceMonitor } from './platform/observability/jian-performance-monitor.js';
import { JianTenantTokenCodec } from './platform/tenancy/jian-tenant-token-codec.js';

export function createJianContainer(config: JianGatewayConfig) {
  const container = createContainer({ injectionMode: InjectionMode.PROXY });

  container.register({
    config: asValue(config),
    destination: asValue(undefined),
    logger: asClass(JianLogger).setLifetime(Lifetime.SINGLETON),
    performanceMonitor: asClass(JianPerformanceMonitor).setLifetime(Lifetime.SINGLETON),
    database: asClass(PostgresDatabase).setLifetime(Lifetime.SINGLETON),
    tenantRepository: asClass(PostgresTenantRepository).setLifetime(Lifetime.SINGLETON),
    tenantTokenCodec: asClass(JianTenantTokenCodec).setLifetime(Lifetime.SINGLETON),
    ensureLocalTenant: asClass(EnsureLocalTenant).setLifetime(Lifetime.SINGLETON),
    provisionTenant: asClass(ProvisionTenant).setLifetime(Lifetime.SINGLETON),
    resolveTenant: asClass(ResolveTenant).setLifetime(Lifetime.SINGLETON),
    tenancyMode: asValue(config.TENANCY_MODE),
    agentRepository: asClass(PostgresAgentRepository).setLifetime(Lifetime.SINGLETON),
    createAgent: asClass(CreateAgent).setLifetime(Lifetime.SINGLETON),
    readAgents: asClass(ReadAgents).setLifetime(Lifetime.SINGLETON),
    updateAgent: asClass(UpdateAgent).setLifetime(Lifetime.SINGLETON),
    deleteAgent: asClass(DeleteAgent).setLifetime(Lifetime.SINGLETON),
    agentsController: asClass(AgentsController).setLifetime(Lifetime.SINGLETON),
    healthController: asClass(HealthController).setLifetime(Lifetime.SINGLETON),
    tenantProvisioningController: asClass(TenantProvisioningController).setLifetime(
      Lifetime.SINGLETON,
    ),
    httpControllers: asFunction(
      ({ agentsController, healthController, tenantProvisioningController }) => [
        healthController,
        agentsController,
        tenantProvisioningController,
      ],
    ).singleton(),
    httpServer: asClass(JianHttpServer).setLifetime(Lifetime.SINGLETON),
    jianGateway: asClass(JianGateway).setLifetime(Lifetime.SINGLETON),
  });

  return container;
}
