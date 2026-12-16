import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createJianApp } from '#gateway/app.js';
import type { JianGatewayConfig } from '#gateway/config.js';
import { EnsureLocalTenant } from '#gateway/core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from '#gateway/core/tenancy/provision-tenant.js';
import { ResolveTenant } from '#gateway/core/tenancy/resolve-tenant.js';
import { resolveMigrationsFolder } from '#gateway/database/migrations.js';
import { createDatabase, type Database } from '#gateway/database.js';
import { listAgents, removeAgent } from '#gateway/features/agents/management.js';
import { InvalidAgentError } from '#gateway/features/agents/profile.js';
import { createLegacyAgents } from '#gateway/platform/database/legacy-agents.js';
import type { LegacyDatabase } from '#gateway/platform/database/legacy-database.js';
import { PostgresTenantRepository } from '#gateway/platform/database/postgres-tenant-repository.js';
import { tenants, tenantTokens } from '#gateway/platform/database/schema.js';
import { JianTenantTokenCodec } from '#gateway/platform/tenancy/jian-tenant-token-codec.js';
import { createLegacyApp } from '../../bin/legacy-app.js';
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
const photo =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

const starterAgentFields = {
  id: expect.any(String),
  archived: false,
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
    ...overrides,
  };
}

async function expectGatewayTables(database: LegacyDatabase): Promise<void> {
  const result = await database.db.execute(sql`
    SELECT
      to_regclass('public.profiles')::text AS profiles,
      to_regclass('public.agents')::text AS agents,
      to_regclass('public.messages')::text AS messages
  `);

  expect(result.rows[0]).toEqual({ profiles: null, agents: 'agents', messages: 'messages' });
}

async function expectAvatarConstraint(database: LegacyDatabase): Promise<void> {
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

async function expectAgentCreationFields(database: LegacyDatabase): Promise<void> {
  const agents = createLegacyAgents(database.db);
  const created = await agents.create({
    name: 'Ada',
    instructions: '',
    avatar: 'bot:shape=orb&color=pearl',
    tenantId: 'local',
  });

  const result = await database.db.execute(sql`
    SELECT
      tenant_id,
      name,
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
    instructions: '',
    avatar: 'bot:shape=orb&color=pearl',
    has_revision: true,
  });
  await agents.update({ id: created.id, tenantId: 'local', changes: { avatar: photo } });
  await agents.update({
    id: created.id,
    tenantId: 'local',
    changes: { instructions: 'Cite the source.' },
  });
  expect(await agents.find('local', created.id)).toMatchObject({
    name: 'Ada',
    instructions: 'Cite the source.',
    avatar: photo,
  });
  for (const invalid of [
    photo.replace('png', 'jpeg'),
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,AAAA',
  ]) {
    await expect(
      agents.update({ id: created.id, tenantId: 'local', changes: { avatar: invalid } }),
    ).rejects.toThrow(InvalidAgentError);
  }
  expect((await agents.find('local', created.id))?.avatar).toBe(photo);
  await agents.update({
    id: created.id,
    tenantId: 'local',
    changes: { avatar: 'bot:shape=cat' },
  });
  expect((await agents.find('local', created.id))?.avatar).toBe('bot:shape=cat');
  await expect(
    agents.create({
      name: 'RemoteAvatar',
      instructions: '',
      avatar: 'https://example.test/avatar.png',
      tenantId: 'local',
    }),
  ).rejects.toThrow(InvalidAgentError);
}

async function expectAgentCrudOverHttp(address: string) {
  const agentsUrl = new URL('/v1/agents', address);
  const create = await fetch(agentsUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Iris', instructions: 'Use metric units.', avatar: photo }),
  });
  expect(create.status).toBe(201);
  const { id } = (await create.json()) as { id: string };
  const agentUrl = new URL(`/v1/agents/${id}`, address);

  const update = await fetch(agentUrl, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instructions: null }),
  });
  expect(update.status).toBe(200);

  const read = await fetch(agentUrl);
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({ id, name: 'Iris', instructions: '', avatar: photo });
  expect((await fetch(agentUrl, { method: 'DELETE' })).status).toBe(204);
  expect((await fetch(agentUrl)).status).toBe(404);
}

async function expectTenantProvisioning(database: LegacyDatabase): Promise<void> {
  const repository = new PostgresTenantRepository({ database });
  const tokens = new JianTenantTokenCodec();
  const provisionTenant = new ProvisionTenant({
    tenantRepository: repository,
    tenantTokenCodec: tokens,
  });
  const resolveTenant = new ResolveTenant({
    tenantRepository: repository,
    tenantTokenCodec: tokens,
  });
  const tenantId = `account${randomBytes(4).toString('hex')}`;
  const agents = createLegacyAgents(database.db);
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
  const existingAgent = await agents.create({
    tenantId: existingTenant,
    name: 'Ada',
    instructions: '',
    avatar: null,
  });
  await provisionTenant.execute(existingTenant);
  expect(await agents.list(existingTenant)).toEqual([existingAgent]);
}

async function expectLocalAgentSetup(database: LegacyDatabase): Promise<void> {
  const ensureLocalTenant = new EnsureLocalTenant({
    tenantRepository: new PostgresTenantRepository({ database }),
  });
  const agents = createLegacyAgents(database.db);
  await Promise.all([ensureLocalTenant.execute(), ensureLocalTenant.execute()]);
  const initial = await agents.list('local');
  expect(initial).toMatchObject([starterAgentFields]);
  const [agent] = initial;
  if (!agent) throw new Error('The default agent was not created.');
  const { id } = agent;
  const revision = await database.db.execute(sql`
    SELECT document->>'name' AS name
    FROM profile_revisions WHERE tenant_id = 'local' AND profile_id = ${id} AND version = 1
  `);
  expect(revision.rows).toEqual([{ name: 'Jian' }]);

  const renamed = await agents.update({ tenantId: 'local', id, changes: { name: 'My Jian' } });
  await ensureLocalTenant.execute();
  expect(await agents.list('local')).toEqual([renamed]);

  await agents.remove({ tenantId: 'local', id });
  await ensureLocalTenant.execute();
  expect(await agents.list('local')).toEqual([]);
}

async function expectEveryDomainTableBelongsToATenant(database: LegacyDatabase): Promise<void> {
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

async function expectCloudAgentAccess(database: Database, config: JianGatewayConfig) {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  const issuerServer = createHttpServer((request, response) => {
    if (request.url !== '/.well-known/jwks.json') return response.writeHead(404).end();
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ keys: [{ ...jwk, kid: 'fixture-key' }] }));
  });
  await new Promise<void>((resolve) => issuerServer.listen(0, '127.0.0.1', resolve));
  const issuerAddress = issuerServer.address();
  if (!issuerAddress || typeof issuerAddress === 'string')
    throw new Error('Expected a TCP address');
  const issuer = `http://127.0.0.1:${issuerAddress.port}`;
  const app = createJianApp(
    { ...config, PORT: 0, TENANCY_MODE: 'cloud', JIAN_CLOUD_URL: issuer },
    database,
  );
  try {
    const address = await app.start();
    const issue = (tenant: string, audience = 'jian-gateway', expiration = '5m') =>
      new SignJWT({ tenant_id: tenant })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'fixture-key' })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject('fixture-account')
        .setIssuedAt()
        .setExpirationTime(expiration)
        .sign(privateKey);
    const bearer = async (tenant: string, audience?: string, expiration?: string) => ({
      Authorization: `Bearer ${await issue(tenant, audience, expiration)}`,
    });
    const catalogUrl = `${address}/v1/agents`;
    expect(
      (await fetch(catalogUrl, { headers: await bearer('tenantone', 'jian-cloud') })).status,
    ).toBe(401);
    expect(
      (await fetch(catalogUrl, { headers: await bearer('tenantone', 'jian-gateway', '-1m') }))
        .status,
    ).toBe(401);
    expect((await fetch(catalogUrl, { headers: await bearer('local') })).status).toBe(401);

    const create = async (tenant: string) => {
      const response = await fetch(catalogUrl, {
        method: 'POST',
        headers: { ...(await bearer(tenant)), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Iris' }),
      });
      expect(response.status).toBe(201);
      return response.json() as Promise<{ id: string }>;
    };
    const owned = await create('tenantone');
    const other = await create('tenanttwo');
    const headers = await bearer('tenantone');
    const catalog = await fetch(catalogUrl, { headers });
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toEqual([owned]);
    expect((await fetch(`${catalogUrl}/${other.id}`, { headers })).status).toBe(404);

    const forbiddenEdit = await fetch(`${catalogUrl}/${other.id}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Wrong tenant' }),
    });
    expect(forbiddenEdit.status).toBe(404);
  } finally {
    await app.stop('SIGTERM');
    await new Promise<void>((resolve) => issuerServer.close(() => resolve()));
  }
}

describe('PostgreSQL integration', () => {
  it(
    'keeps the archived Gateway fixtures working against their own migrations',
    async () => {
      const databaseDir = await mkdtemp(join(tmpdir(), 'jian-gateway-postgres-'));
      const databasePort = await reservePort();
      const config = integrationConfig({
        PORT: 0,
        DATABASE_DIR: databaseDir,
        DATABASE_PORT: databasePort,
      });
      const { gateway, database } = createLegacyApp(config);
      try {
        await gateway.start();
        await expectGatewayTables(database);
        await expectAutonomyUpgrade(database);
        await expectEveryDomainTableBelongsToATenant(database);
        await expectLocalAgentSetup(database);
        await expectAvatarConstraint(database);
        await expectAgentCreationFields(database);
        await expectAgentInstructions(database);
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
        await rm(databaseDir, { recursive: true, force: true });
      }
    },
    embeddedDatabaseTimeout,
  );

  it(
    'starts embedded PostgreSQL and preserves agents and provider access across app instances',
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), 'jian-embedded-postgres-'));
      const config = integrationConfig({
        PORT: 0,
        DATABASE_DIR: join(workspace, 'postgres'),
        DATABASE_PORT: await reservePort(),
        JIAN_MASTER_KEY: undefined,
      });
      const upstream = createHttpServer((request, reply) => {
        if (
          request.url !== '/v1/models' ||
          request.headers.authorization !== 'Bearer fixture-provider-key'
        ) {
          return reply.writeHead(401).end();
        }
        reply.setHeader('Content-Type', 'application/json');
        reply.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
      });
      const app = createJianApp(config);
      const { database } = app;
      try {
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
        const upstreamAddress = upstream.address();
        if (!upstreamAddress || typeof upstreamAddress === 'string') {
          throw new Error('Expected a TCP address');
        }
        const address = await app.start();
        const health = await fetch(`${address}/health`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({ status: 'ok' });
        const appSpec = await app.openapi();
        expect(appSpec.paths?.['/v1/agents']?.get?.operationId).toBe('listAgents');
        const catalog = await fetch(`${address}/v1/agents`);
        expect(catalog.status).toBe(200);
        expect(await catalog.json()).toMatchObject([starterAgentFields]);
        await expectAgentCrudOverHttp(address);
        const encoding = await database.db.execute(sql`SHOW server_encoding`);
        expect(encoding.rows).toEqual([{ server_encoding: 'UTF8' }]);
        const connected = await fetch(`${address}/v1/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'openai-compatible',
            mode: 'api',
            credential: 'fixture-provider-key',
            baseUrl: `http://127.0.0.1:${upstreamAddress.port}/v1`,
          }),
        });
        expect(connected.status).toBe(201);
        const initial = await listAgents(database.db, 'local');
        const starter = initial[0];
        if (!starter) throw new Error('The starter agent was not created.');
        await removeAgent(database.db, { tenantId: 'local', id: starter.id });

        const restarted = createJianApp(config, database);
        try {
          const restartedAddress = await restarted.start();
          const list = await fetch(`${restartedAddress}/v1/agents`);
          expect(await list.json()).toEqual([]);
          const models = await fetch(
            `${restartedAddress}/v1/llm/models?provider=openai-compatible`,
          );
          expect(models.status).toBe(200);
          expect(await models.json()).toMatchObject([{ id: 'fixture-model' }]);
        } finally {
          await restarted.stop('SIGTERM');
        }
      } finally {
        await app.stop('SIGTERM');
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
        await rm(workspace, { recursive: true, force: true });
      }
    },
    embeddedDatabaseTimeout,
  );

  it.skipIf(!externalDatabaseUrl)(
    'applies the new journal once when two replicas share a database with legacy tables',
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
      const database = createDatabase(config);
      const replica = createDatabase(config);

      try {
        await database.db.execute(sql`CREATE TABLE public.agents (name text NOT NULL)`);
        await database.db.execute(sql`INSERT INTO public.agents VALUES ('Legacy agent')`);
        await Promise.all([database.migrate(), replica.migrate()]);
        expect((await replica.db.execute(sql`SELECT name FROM public.agents`)).rows).toEqual([
          { name: 'Legacy agent' },
        ]);
        const expectedMigrations = readMigrationFiles({
          migrationsFolder: resolveMigrationsFolder(import.meta.url),
        });
        expect(
          (await replica.db.execute(sql`SELECT * FROM jian_migrations.__drizzle_migrations`)).rows,
        ).toHaveLength(expectedMigrations.length);

        await expectCloudAgentAccess(database, config);
      } finally {
        await Promise.all([database.close(), replica.close()]);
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
