import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from 'pg';
import { afterEach, expect, it } from 'vitest';
import { readConfig } from '#gateway/config.js';
import { reservePort } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  // Close replicas before dropping the database that they use.
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function disposableDatabase(adminUrl: string) {
  const name = `jian_replica_it_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  cleanup.push(async () => {
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  return `http://127.0.0.1:${address.port}`;
}

async function cloudIssuer() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  const server = createServer((request, reply) => {
    if (request.url !== '/.well-known/jwks.json') return reply.writeHead(404).end();
    reply.setHeader('Content-Type', 'application/json');
    reply.end(JSON.stringify({ keys: [{ ...jwk, kid: 'test-cloud' }] }));
  });
  const origin = await listen(server);

  return {
    origin,
    async authorize(tenant: string) {
      const token = await new SignJWT({ tenant_id: tenant })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'test-cloud' })
        .setSubject('test-account')
        .setIssuer(origin)
        .setAudience('jian-gateway')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return { Authorization: `Bearer ${token}` };
    },
  };
}

async function startReplica(environment: NodeJS.ProcessEnv) {
  const port = await reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const replica = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      ...environment,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  replica.stdout.on('data', (chunk) => (logs += chunk));
  replica.stderr.on('data', (chunk) => (logs += chunk));
  const exited = once(replica, 'exit');
  const stop = async (signal: NodeJS.Signals) => {
    if (replica.exitCode === null && replica.signalCode === null) replica.kill(signal);
    await exited;
  };
  cleanup.push(() => stop('SIGTERM'));
  try {
    await expect
      .poll(
        () =>
          call(origin, '/health').then(
            (res) => res.status,
            () => 0,
          ),
        { timeout: 12_000 },
      )
      .toBe(200);
  } catch (cause) {
    throw new Error(`Replica did not become ready.\n${logs}`, { cause });
  }
  return { origin, stop };
}

function call(origin: string, path: string, options: RequestInit = {}) {
  return fetch(origin + path, { signal: AbortSignal.timeout(3_000), ...options });
}

it.skipIf(!databaseUrl || !redisUrl)(
  'routes multiple tenants through the active Gateway and takes over after a replica crashes',
  async () => {
    if (!databaseUrl || !redisUrl) return;
    const cloud = await cloudIssuer();
    const environment = {
      HOST: '0.0.0.0',
      TENANCY_MODE: 'cloud',
      JIAN_CLOUD_URL: cloud.origin,
      DATABASE_URL: await disposableDatabase(databaseUrl),
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_REDIS_URL: redisUrl,
    };
    const first = await startReplica(environment);
    const alpha = await cloud.authorize('alpha');
    const bravo = await cloud.authorize('bravo');
    const agentsPath = '/v1/agents';

    // Seed the shard while only the first replica is eligible to own it.
    expect((await call(first.origin, agentsPath, { headers: alpha })).status).toBe(200);
    const second = await startReplica(environment);
    expect((await call(second.origin, agentsPath)).status).toBe(401);

    // A request already forwarded once can run only on the shard's owner.
    const forwarded = (authorization: { Authorization: string }) => ({
      ...authorization,
      'x-jian-replica-hop': '1',
    });
    expect((await call(first.origin, agentsPath, { headers: forwarded(alpha) })).status).toBe(200);
    expect((await call(second.origin, agentsPath, { headers: forwarded(alpha) })).status).toBe(503);

    const created = await call(second.origin, agentsPath, {
      method: 'POST',
      headers: { ...alpha, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alpha agent' }),
    });
    expect(created.status).toBe(201);
    const agent: { id: string } = await created.json();
    expect(
      (await call(second.origin, `${agentsPath}/${agent.id}`, { headers: bravo })).status,
    ).toBe(404);

    // A different installation can share Redis even when Cloud issues the same tenant ID.
    const isolatedInstallation = await startReplica({
      ...environment,
      DATABASE_URL: await disposableDatabase(databaseUrl),
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
    });
    const elsewhere = await call(isolatedInstallation.origin, agentsPath, {
      headers: forwarded(alpha),
    });
    expect(elsewhere.status).toBe(200);
    expect(await elsewhere.json()).toEqual([]);

    // The second replica can own new shards without displacing Alpha's current owner.
    const newTenants = await Promise.all(
      Array.from({ length: 24 }, (_, index) => cloud.authorize(`tenant${index}`)),
    );
    const results = await Promise.all(
      newTenants.map((headers) => call(second.origin, agentsPath, { headers: forwarded(headers) })),
    );
    expect(results.map((response) => response.status)).toContain(200);
    await Promise.all(results.map((response) => response.json()));
    const beforeCrash = await call(second.origin, agentsPath, { headers: alpha });
    expect(await beforeCrash.json()).toEqual([agent]);
    expect((await call(second.origin, agentsPath, { headers: forwarded(alpha) })).status).toBe(503);

    await first.stop('SIGKILL');
    // A late request can observe the crashed owner until its Redis lease expires.
    await expect
      .poll(() => call(second.origin, agentsPath, { headers: alpha }).then((res) => res.status), {
        timeout: 8_000,
      })
      .toBe(200);
    const list = await call(second.origin, agentsPath, { headers: alpha });
    expect(await list.json()).toEqual([agent]);
    const isolated = await call(second.origin, agentsPath, { headers: bravo });
    expect(await isolated.json()).toEqual([]);

    const replacement = await startReplica(environment);
    await second.stop('SIGTERM');
    const recovered = await call(replacement.origin, agentsPath, { headers: alpha });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual([agent]);
  },
);

it.skipIf(!databaseUrl)('accepts the same configured VPS token after restart', async () => {
  if (!databaseUrl) return;
  const token = randomBytes(32).toString('base64url');
  const environment = {
    TENANCY_MODE: 'local',
    JIAN_LOCAL_ACCESS_TOKEN: token,
    JIAN_REDIS_URL: undefined,
    DATABASE_URL: await disposableDatabase(databaseUrl),
    JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
  };
  const first = await startReplica(environment);
  const path = '/v1/agents';
  const headers = { Authorization: `Bearer ${token}` };
  expect((await call(first.origin, path)).status).toBe(401);
  const list = await call(first.origin, path, { headers });
  expect(list.status).toBe(200);
  const agents = await list.json();

  await first.stop('SIGTERM');
  const restarted = await startReplica(environment);
  expect(
    (await call(restarted.origin, path, { headers: { Authorization: 'Bearer invalid' } })).status,
  ).toBe(401);
  const afterRestart = await call(restarted.origin, path, { headers });
  expect(afterRestart.status).toBe(200);
  expect(await afterRestart.json()).toEqual(agents);
});

it('requires credentials for a self-hosted listener exposed to the network', () => {
  expect(() => readConfig({ HOST: '0.0.0.0' })).toThrow('JIAN_LOCAL_ACCESS_TOKEN');
  const token = randomBytes(32).toString('base64url');
  expect(
    readConfig({ HOST: '0.0.0.0', JIAN_LOCAL_ACCESS_TOKEN: token }).JIAN_LOCAL_ACCESS_TOKEN,
  ).toBe(token);
});

it('requires a shared master key in cloud mode or with external PostgreSQL', () => {
  expect(readConfig({}).JIAN_MASTER_KEY).toBeUndefined();
  expect(() => readConfig({ TENANCY_MODE: 'cloud' })).toThrow('JIAN_MASTER_KEY');
  expect(() => readConfig({ DATABASE_URL: 'postgres://example.test/jian' })).toThrow(
    'JIAN_MASTER_KEY',
  );

  const key = randomBytes(32).toString('base64');
  const config = readConfig({
    TENANCY_MODE: 'cloud',
    DATABASE_URL: 'postgres://example.test/jian',
    JIAN_REDIS_URL: 'redis://example.test',
    JIAN_MASTER_KEY: key,
  });
  expect(config.JIAN_MASTER_KEY).toBe(key);
});

it('ignores the removed provisioning, shell and replica address environment variables', () => {
  const variables = {
    CLOUD_PROVISIONING_TOKEN: 'old',
    JIAN_CODING_SHELL: 'old',
    JIAN_REPLICA_URL: 'old',
  };
  expect(readConfig(variables)).toEqual(readConfig({}));
});
