import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createJianContainer } from '../../src/container.js';
import { InvalidAgentError } from '../../src/core/agents/agent.js';
import { CreateAgent } from '../../src/core/agents/create-agent.js';
import { UpdateAgent } from '../../src/core/agents/update-agent.js';
import type { JianGateway } from '../../src/core/jian-gateway.js';
import { EnsureLocalTenant } from '../../src/core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from '../../src/core/tenancy/provision-tenant.js';
import { ResolveTenant } from '../../src/core/tenancy/resolve-tenant.js';
import type { JianGatewayConfig } from '../../src/platform/config/config.js';
import { PostgresAgentRepository } from '../../src/platform/database/postgres-agent-repository.js';
import { PostgresDatabase } from '../../src/platform/database/postgres-database.js';
import { PostgresTenantRepository } from '../../src/platform/database/postgres-tenant-repository.js';
import { tenants, tenantTokens } from '../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../src/platform/http/jian-http-server.js';
import { JianLogger } from '../../src/platform/logging/jian-logger.js';
import { JianTenantTokenCodec } from '../../src/platform/tenancy/jian-tenant-token-codec.js';
import { expectAutonomyUpgrade } from './autonomy-upgrade.js';
import { expectAgentInstructions } from './database/agent-instructions.js';
import { expectConversationAudio } from './http/audio.js';
import { expectAutonomy } from './http/autonomy.js';
import { expectAutonomyTurn } from './http/autonomy-turn.js';
import { expectGatewayCatalog } from './http/gateway-catalog.js';
import { expectGatewayEvents } from './http/gateway-events.js';
import { expectGroups } from './http/groups.js';
import { embeddedDatabaseTimeout } from './http/helpers.js';
import { expectImageGeneration } from './http/image-generation.js';
import { expectLiveCallHistory } from './http/live-call-history.js';
import { expectLlmRuntime } from './http/llm-runtime.js';
import { expectMemories } from './http/memories.js';
import { expectWebSearch } from './http/web-search.js';
import { expectWorkspaceSkills } from './http/workspace-skills.js';

const externalDatabaseUrl = process.env.TEST_DATABASE_URL;
const createdExternalDatabases: { adminUrl: string; name: string }[] = [];
const starterAgentFields = {
  id: expect.any(String),
  archived: false,
  role: 'personal-assistant',
};

async function reservePort(): Promise<number> {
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

function integrationConfig(overrides: Partial<JianGatewayConfig> = {}): JianGatewayConfig {
  return {
    HOST: '127.0.0.1',
    PORT: 4311,
    TENANCY_MODE: 'local',
    CLOUD_PROVISIONING_TOKEN: undefined,
    JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    DATABASE_URL: undefined,
    DATABASE_DIR: './data/postgres',
    DATABASE_PORT: 54321,
    LOG_LEVEL: 'silent',
    ...overrides,
  };
}

async function expectGatewayTables(database: PostgresDatabase): Promise<void> {
  const result = await database.db.execute(sql`
    SELECT
      to_regclass('public.profiles')::text AS profiles,
      to_regclass('public.agents')::text AS agents,
      to_regclass('public.messages')::text AS messages
  `);

  expect(result.rows[0]).toEqual({ profiles: null, agents: 'agents', messages: 'messages' });
}

async function expectAvatarConstraint(database: PostgresDatabase): Promise<void> {
  const profile = (avatar: string) =>
    database.db.execute(sql`
      INSERT INTO agents (id, tenant_id, name, instructions, avatar, model, identity, context_policy, version)
      VALUES (
        gen_random_uuid(),
        'local',
        'Test agent',
        '',
        ${avatar},
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::jsonb,
        1
      )
    `);

  await expect(profile('bot:shape=orb&color=pearl')).resolves.toBeDefined();
  await expect(profile('https://example.test/avatar.png')).rejects.toMatchObject({
    cause: { code: '23514', constraint: 'agents_avatar_format' },
  });
}

async function expectAgentCreationFields(database: PostgresDatabase): Promise<void> {
  const config = integrationConfig();
  const agentRepository = new PostgresAgentRepository({ database });
  const logger = new JianLogger({ config });
  const createAgent = new CreateAgent({ agentRepository, logger });
  const created = await createAgent.execute({
    name: 'Ada',
    role: 'developer',
    instructions: '',
    avatar: 'bot:shape=orb&color=pearl',
    tenantId: 'local',
  });

  const result = await database.db.execute(sql`
    SELECT
      tenant_id,
      name,
      role,
      instructions,
      avatar,
      EXISTS (
        SELECT 1 FROM profile_revisions WHERE profile_id = ${created.id} AND version = 1
      ) AS has_revision
    FROM agents
    WHERE id = ${created.id}
  `);

  expect(result.rows[0]).toEqual({
    tenant_id: 'local',
    name: 'Ada',
    role: 'developer',
    instructions: '',
    avatar: 'bot:shape=orb&color=pearl',
    has_revision: true,
  });
  const photo =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const updateAgent = new UpdateAgent({ agentRepository, logger });
  await updateAgent.execute({ id: created.id, tenantId: 'local', changes: { avatar: photo } });
  await updateAgent.execute({
    id: created.id,
    tenantId: 'local',
    changes: { role: 'research-partner' },
  });
  expect(await agentRepository.find('local', created.id)).toMatchObject({
    name: 'Ada',
    role: 'research-partner',
    instructions: '',
    avatar: photo,
  });
  for (const invalid of [
    photo.replace('png', 'jpeg'),
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,AAAA',
  ]) {
    await expect(
      updateAgent.execute({ id: created.id, tenantId: 'local', changes: { avatar: invalid } }),
    ).rejects.toThrow(InvalidAgentError);
  }
  expect((await agentRepository.find('local', created.id))?.avatar).toBe(photo);
  await updateAgent.execute({
    id: created.id,
    tenantId: 'local',
    changes: { avatar: 'bot:shape=cat' },
  });
  expect((await agentRepository.find('local', created.id))?.avatar).toBe('bot:shape=cat');
  await expect(
    createAgent.execute({
      name: 'RemoteAvatar',
      role: null,
      instructions: '',
      avatar: 'https://example.test/avatar.png',
      tenantId: 'local',
    }),
  ).rejects.toThrow(InvalidAgentError);
}

async function expectTenantProvisioning(database: PostgresDatabase): Promise<void> {
  const config = integrationConfig();
  const repository = new PostgresTenantRepository({ database });
  const tokens = new JianTenantTokenCodec();
  const logger = new JianLogger({ config });
  const provisionTenant = new ProvisionTenant({
    tenantRepository: repository,
    tenantTokenCodec: tokens,
    logger,
  });
  const resolveTenant = new ResolveTenant({
    tenantRepository: repository,
    tenantTokenCodec: tokens,
  });
  const tenantId = `account${randomBytes(4).toString('hex')}`;
  const agents = new PostgresAgentRepository({ database });
  const provisioned = await provisionTenant.execute(tenantId);
  const initial = await agents.list(tenantId);
  expect(initial).toMatchObject([starterAgentFields]);
  const rotated = await provisionTenant.execute(tenantId);
  expect(await agents.list(tenantId)).toEqual(initial);

  expect(provisioned.token).toMatch(/^jo_[A-Za-z0-9_-]{43}$/);
  expect(await resolveTenant.execute(provisioned.token)).toBeNull();
  expect(await resolveTenant.execute(rotated.token)).toBe(tenantId);
  expect(await resolveTenant.execute('jo_unknown_token')).toBeNull();

  const storedTokens = await database.db
    .select({ tokenHash: tenantTokens.tokenHash, revokedAt: tenantTokens.revokedAt })
    .from(tenantTokens)
    .where(eq(tenantTokens.tenantId, tenantId));
  expect(storedTokens).toHaveLength(2);
  expect(storedTokens).toContainEqual({
    tokenHash: tokens.hash(provisioned.token),
    revokedAt: expect.any(Date),
  });
  expect(storedTokens).toContainEqual({
    tokenHash: tokens.hash(rotated.token),
    revokedAt: null,
  });
  expect(
    storedTokens.every(({ tokenHash }) => ![provisioned.token, rotated.token].includes(tokenHash)),
  ).toBe(true);

  const existingTenant = `account${randomBytes(4).toString('hex')}`;
  await database.db.insert(tenants).values({ id: existingTenant });
  const existingAgent = await agents.create(existingTenant, {
    name: 'Ada',
    role: 'developer',
    instructions: '',
    avatar: null,
  });
  await provisionTenant.execute(existingTenant);
  expect(await agents.list(existingTenant)).toEqual([existingAgent]);
}

async function expectLocalAgentSetup(database: PostgresDatabase): Promise<void> {
  const ensureLocalTenant = new EnsureLocalTenant({
    tenantRepository: new PostgresTenantRepository({ database }),
  });
  const agents = new PostgresAgentRepository({ database });
  await Promise.all([ensureLocalTenant.execute(), ensureLocalTenant.execute()]);
  const initial = await agents.list('local');
  expect(initial).toMatchObject([starterAgentFields]);
  const [agent] = initial;
  if (!agent) throw new Error('The default agent was not created.');
  const { id } = agent;
  const revision = await database.db.execute(sql`
    SELECT document->>'role' AS role
    FROM profile_revisions WHERE tenant_id = 'local' AND profile_id = ${id} AND version = 1
  `);
  expect(revision.rows).toEqual([{ role: 'personal-assistant' }]);

  const renamed = await agents.update('local', id, (current) => ({ ...current, name: 'My Jian' }));
  await ensureLocalTenant.execute();
  expect(await agents.list('local')).toEqual([renamed]);

  await agents.delete('local', id);
  await ensureLocalTenant.execute();
  expect(await agents.list('local')).toEqual([]);
}

async function expectEveryDomainTableBelongsToATenant(database: PostgresDatabase): Promise<void> {
  const result = await database.db.execute(sql`
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenant_id' AND is_nullable = 'NO'
  `);
  const tenantTables = new Set(result.rows.map((row) => row.table_name));
  const tables = await database.db.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  const domainTables = tables.rows
    .map((row) => row.table_name)
    .filter((tableName) => tableName !== 'tenants');

  expect(domainTables.filter((tableName) => !tenantTables.has(tableName))).toEqual([]);
}

describe('PostgreSQL integration', () => {
  it(
    'starts embedded PostgreSQL, applies migrations, and closes cleanly',
    async () => {
      const databaseDir = await mkdtemp(join(tmpdir(), 'jian-gateway-postgres-'));
      const databasePort = await reservePort();
      const config = integrationConfig({
        PORT: 0,
        DATABASE_DIR: databaseDir,
        DATABASE_PORT: databasePort,
        LOG_LEVEL: process.platform === 'win32' ? 'debug' : 'silent',
      });
      const container = createJianContainer(config);
      const gateway = container.resolve<JianGateway>('jianGateway');
      const database = container.resolve<PostgresDatabase>('database');
      try {
        await gateway.start();
        const { address } = container.resolve<JianHttpServer>('httpServer');
        const catalog = await fetch(`${address}/v1/agents`);
        expect(catalog.status).toBe(200);
        expect(await catalog.json()).toMatchObject([starterAgentFields]);
        const encoding = await database.db.execute(sql`SHOW server_encoding`);
        expect(encoding.rows).toEqual([{ server_encoding: 'UTF8' }]);
        await expectGatewayTables(database);
        await expectAutonomyUpgrade(database);
        await expectEveryDomainTableBelongsToATenant(database);
        await expectLocalAgentSetup(database);
        await expectAvatarConstraint(database);
        await expectAgentCreationFields(database);
        await expectAgentInstructions(database, new JianLogger({ config }));
        await expectTenantProvisioning(database);
        await expectAutonomy(database, { ...config, PORT: await reservePort() });
        await expectAutonomyTurn(database, { ...config, PORT: await reservePort() });
        await expectGroups(database, { ...config, PORT: await reservePort() });
        await expectLlmRuntime(database, { ...config, PORT: await reservePort() });
        await expectWebSearch(database, { ...config, PORT: await reservePort() });
        await expectImageGeneration(database, { ...config, PORT: await reservePort() });
        await expectConversationAudio(database, { ...config, PORT: await reservePort() });
        await expectLiveCallHistory(database);
        await expectMemories(database, { ...config, PORT: await reservePort() });
        await expectWorkspaceSkills(database, { ...config, PORT: await reservePort() });
        await expectGatewayEvents(database, { ...config, PORT: await reservePort() });
        await expectGatewayCatalog(database, { ...config, PORT: await reservePort() });
      } finally {
        await gateway.stop('SIGTERM');
        await container.dispose();
        await rm(databaseDir, { recursive: true, force: true });
      }
    },
    embeddedDatabaseTimeout,
  );

  it.skipIf(!externalDatabaseUrl)(
    'uses an external PostgreSQL URL without starting embedded PostgreSQL',
    async () => {
      if (!externalDatabaseUrl) return;

      const adminUrl = new URL(externalDatabaseUrl);
      const databaseName = `jian_gateway_it_${randomBytes(6).toString('hex')}`;
      const adminDatabase = adminUrl.pathname.slice(1) || 'postgres';
      const client = new Client({ connectionString: externalDatabaseUrl });
      await client.connect();

      try {
        await client.query(`CREATE DATABASE "${databaseName}"`);
      } finally {
        await client.end();
      }

      createdExternalDatabases.push({ adminUrl: externalDatabaseUrl, name: databaseName });
      adminUrl.pathname = `/${databaseName}`;

      const config = integrationConfig({
        DATABASE_URL: adminUrl.toString(),
        // This path and port would fail if the external URL accidentally booted the local server.
        DATABASE_DIR: join(tmpdir(), `jian-unused-${databaseName}`),
        DATABASE_PORT: 0,
      });
      const database = new PostgresDatabase({
        config,
        logger: new JianLogger({ config }),
      });

      try {
        await database.migrate();
        await expectGatewayTables(database);
        await expectEveryDomainTableBelongsToATenant(database);
        await expectAvatarConstraint(database);
        await expectAgentCreationFields(database);
        await expectTenantProvisioning(database);
      } finally {
        await database.close();
        const admin = new URL(externalDatabaseUrl);
        admin.pathname = `/${adminDatabase}`;
        const cleanup = new Client({ connectionString: admin.toString() });
        await cleanup.connect();
        try {
          await cleanup.query(`DROP DATABASE "${databaseName}"`);
          createdExternalDatabases.pop();
        } finally {
          await cleanup.end();
        }
      }
    },
    60_000,
  );
});

afterAll(async () => {
  for (const { adminUrl, name } of createdExternalDatabases) {
    const url = new URL(adminUrl);
    const databaseName = url.pathname.slice(1) || 'postgres';
    url.pathname = `/${databaseName}`;
    const cleanup = new Client({ connectionString: url.toString() });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS "${name}"`);
    } finally {
      await cleanup.end();
    }
  }
});
