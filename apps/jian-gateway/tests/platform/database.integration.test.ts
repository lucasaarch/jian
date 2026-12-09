import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import type { JianGatewayConfig } from '../../src/platform/config/config.js';
import { PostgresDatabase } from '../../src/platform/database/postgres-database.js';
import { JianLogger } from '../../src/platform/logging/jian-logger.js';

const externalDatabaseUrl = process.env.TEST_DATABASE_URL;
const createdExternalDatabases: { adminUrl: string; name: string }[] = [];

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
      to_regclass('public.messages')::text AS messages
  `);

  expect(result.rows[0]).toEqual({ profiles: 'profiles', messages: 'messages' });
}

describe('PostgreSQL integration', () => {
  it('starts embedded PostgreSQL, applies migrations, and closes cleanly', async () => {
    const databaseDir = await mkdtemp(join(tmpdir(), 'jian-gateway-postgres-'));
    const databasePort = await reservePort();
    const config = integrationConfig({ DATABASE_DIR: databaseDir, DATABASE_PORT: databasePort });
    const database = new PostgresDatabase({
      config,
      logger: new JianLogger({ config }),
    });

    try {
      await database.migrate();
      await expectGatewayTables(database);
    } finally {
      await database.close();
      await rm(databaseDir, { recursive: true, force: true });
    }
  }, 60_000);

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
