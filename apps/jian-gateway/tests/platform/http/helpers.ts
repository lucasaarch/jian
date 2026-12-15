import { createServer } from 'node:net';
import { afterEach } from 'vitest';
import type { CreateAgentUseCase } from '../../../src/core/agents/create-agent.js';
import { AgentNotFoundError } from '../../../src/core/agents/read-agents.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { ResolveTenantUseCase } from '../../../src/core/tenancy/resolve-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { AgentsController } from '../../../src/platform/http/controllers/agents-controller.js';
import { HealthController } from '../../../src/platform/http/controllers/health-controller.js';
import { TenantProvisioningController } from '../../../src/platform/http/controllers/tenant-provisioning-controller.js';
import { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

// A cold Windows runner can spend over 30 seconds creating PostgreSQL before the first request.
export const embeddedDatabaseTimeout = process.platform === 'win32' ? 90_000 : 60_000;

export function trackHttpServer(): (server: JianHttpServer) => void {
  let server: JianHttpServer | undefined;
  afterEach(async () => {
    await server?.stop('SIGTERM');
    server = undefined;
  });

  return (startedServer) => {
    server = startedServer;
  };
}

export async function reservePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

export const testCreateAgent: CreateAgentUseCase = {
  async execute({ tenantId: _tenantId, ...input }) {
    return {
      id: '2d4ab9e6-ade9-4d67-a03c-08a270f71072',
      ...input,
      archived: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
  },
};

const defaultResolveTenant: ResolveTenantUseCase = { execute: async () => null };
const defaultProvisionTenant: ProvisionTenantUseCase = {
  execute: async (tenantId) => ({ tenantId, token: 'jo_test_token' }),
};

export async function startTestHttpServer(
  options: {
    mode?: 'local' | 'cloud';
    createAgent?: CreateAgentUseCase;
    resolveTenant?: ResolveTenantUseCase;
    provisionTenant?: ProvisionTenantUseCase;
  } = {},
): Promise<{ server: JianHttpServer; baseUrl: string }> {
  const port = await reservePort();
  const mode = options.mode ?? 'local';
  const config: JianGatewayConfig = {
    HOST: '127.0.0.1',
    PORT: port,
    TENANCY_MODE: mode,
    CLOUD_PROVISIONING_TOKEN:
      mode === 'cloud' ? 'synthetic-provisioning-secret-long-enough' : undefined,
    JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    DATABASE_URL: undefined,
    DATABASE_DIR: './data/postgres',
    DATABASE_PORT: 54321,
    LOG_LEVEL: 'silent',
  };
  const server = new JianHttpServer({
    config,
    controllers: [
      new HealthController(),
      new AgentsController({
        createAgent: options.createAgent ?? testCreateAgent,
        readAgents: {
          list: async () => [],
          find: async () => {
            throw new AgentNotFoundError();
          },
        },
        updateAgent: {
          execute: async () => {
            throw new AgentNotFoundError();
          },
        },
        deleteAgent: {
          execute: async () => {
            throw new AgentNotFoundError();
          },
        },
      }),
      new TenantProvisioningController({
        config,
        provisionTenant: options.provisionTenant ?? defaultProvisionTenant,
      }),
    ],
    resolveTenant: options.resolveTenant ?? defaultResolveTenant,
  });
  await server.start();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}
