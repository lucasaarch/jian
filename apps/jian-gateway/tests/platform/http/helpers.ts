import { createServer } from 'node:net';
import { afterEach } from 'vitest';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { ProvisionTenantUseCase } from '#gateway/core/tenancy/provision-tenant.js';
import type { ResolveTenantUseCase } from '#gateway/core/tenancy/resolve-tenant.js';
import type { Agents } from '#gateway/features/agents/management.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import { createAgentEndpoints } from '#gateway/http/handlers/agents.js';
import { HealthController } from '#gateway/platform/http/controllers/health-controller.js';
import { TenantProvisioningController } from '#gateway/platform/http/controllers/tenant-provisioning-controller.js';
import { JianHttpServer } from '#gateway/platform/http/jian-http-server.js';
import { registerRoutes } from '#gateway/routes.js';

// A cold Windows runner can spend over 30 seconds creating PostgreSQL before the first request.
export const embeddedDatabaseTimeout = process.platform === 'win32' ? 90_000 : 60_000;

export function trackHttpServer(): (server: Pick<JianHttpServer, 'stop'>) => void {
  let server: Pick<JianHttpServer, 'stop'> | undefined;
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

export const testCreateAgent: Agents['create'] = async ({ tenantId: _tenantId, ...input }) => ({
  id: '2d4ab9e6-ade9-4d67-a03c-08a270f71072',
  ...input,
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

async function missingAgent(): Promise<never> {
  throw new AgentNotFoundError();
}

const defaultResolveTenant: ResolveTenantUseCase = { execute: async () => null };
const defaultProvisionTenant: ProvisionTenantUseCase = {
  execute: async (tenantId) => ({ tenantId, token: 'jo_test_token' }),
};

export async function startTestHttpServer(
  options: {
    mode?: 'local' | 'cloud';
    createAgent?: Agents['create'];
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
  };
  const server = new JianHttpServer({
    config,
    controllers: [
      new HealthController(),
      {
        register: (app) =>
          registerRoutes(app, {
            agents: createAgentEndpoints({
              create: options.createAgent ?? testCreateAgent,
              list: async () => [],
              find: missingAgent,
              update: missingAgent,
              remove: missingAgent,
            }),
          }),
      },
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
