import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ProvisionTenant } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

export async function expectGatewayCatalog(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-secret-long-enough',
  });
  container.register('database', asValue(database));
  const server = container.resolve<JianHttpServer>('httpServer');
  const provision = container.resolve<ProvisionTenant>('provisionTenant');

  try {
    const { tenantId, token } = await provision.execute('catalogtest');
    const starter = await provision.execute('catalogstarter');
    const agentId = randomUUID();
    const providerId = randomUUID();
    await database.db.execute(sql`
      INSERT INTO agents (
        tenant_id, id, name, role, archived_at, instructions, model, identity, context_policy,
        version, created_at
      ) VALUES (
        ${tenantId}, ${agentId}, 'Archive Agent', 'developer', now(), repeat('private ', 2000),
        '{}', '{}', '{}', 1, '2000-01-01'
      )
    `);
    await database.db.execute(sql`
      INSERT INTO agents (tenant_id, id, name, instructions, model, identity, context_policy, version)
      SELECT ${tenantId}, gen_random_uuid(), n::text, '', '{}', '{}', '{}', 1
      FROM generate_series(1, 201) AS n
    `);
    await database.db.execute(sql`
      INSERT INTO providers (
        tenant_id, id, name, kind, credential, active, base_url, revoked_at, created_at
      ) VALUES
        (${tenantId}, ${providerId}, 'Legacy name', 'anthropic', 'subscription', true,
          'http://example.test', NULL, '2000-01-01'),
        (${tenantId}, gen_random_uuid(), 'Revoked', 'openai', 'key', false,
          NULL, now(), '2000-01-01'),
        (${tenantId}, gen_random_uuid(), 'Unsupported', 'ollama', 'key', false,
          NULL, NULL, '2000-01-01')
    `);
    await database.db.execute(sql`
      INSERT INTO providers (tenant_id, id, name, kind, active)
      SELECT ${tenantId}, gen_random_uuid(), n::text, 'openai', false
      FROM generate_series(1, 201) AS n
    `);
    await server.start();
    const url = `${server.address}/v1/catalog`;
    expect((await fetch(url)).status).toBe(401);

    const getCatalog = async (accessToken: string) => {
      const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        agents: { total: number; items: unknown[] };
        providers: { total: number; items: unknown[] };
      };
    };
    const catalog = await getCatalog(token);
    expect(catalog.agents.total).toBe(203);
    expect(catalog.agents.items).toHaveLength(200);
    expect(catalog.agents.items[0]).toEqual({
      id: agentId,
      name: 'Archive Agent',
      role: 'developer',
      archived: true,
    });
    expect(catalog.providers.total).toBe(202);
    expect(catalog.providers.items).toHaveLength(200);
    expect(catalog.providers.items[0]).toEqual({
      id: providerId,
      provider: 'anthropic',
      mode: 'subscription',
      label: 'Legacy name',
      active: true,
    });
    expect(await getCatalog(starter.token)).toEqual({
      agents: {
        total: 1,
        items: [
          { id: expect.any(String), name: 'Jian', role: 'personal-assistant', archived: false },
        ],
      },
      providers: { total: 0, items: [] },
    });
    await database.db.execute(sql`DELETE FROM agents WHERE tenant_id = ${starter.tenantId}`);
    expect(await getCatalog(starter.token)).toEqual({
      agents: { total: 0, items: [] },
      providers: { total: 0, items: [] },
    });
  } finally {
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
