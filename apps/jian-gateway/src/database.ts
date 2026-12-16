/**
 * Owns the Gateway's PostgreSQL lifecycle. One app owns each pool, its notification listener,
 * and, for local installations, the PostgreSQL process started for that data directory.
 * Gateway features borrow the Drizzle client and use the tables declared in schema.ts.
 *
 * Composition is lazy. Creating the app registers routes and allocates a pool without opening
 * a connection or looking up native executables. Startup prepares the database before HTTP
 * accepts traffic. Shutdown closes the notification listener and drains the pool before stopping
 * embedded PostgreSQL, so it does not terminate sockets the Gateway is still using.
 */
import { resolve } from 'node:path';
import type { MigrationConfig } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { JianGatewayConfig } from './config.js';
import {
  embeddedConnectionString,
  ensureEmbeddedDatabase,
  startEmbeddedPostgres,
} from './database/embedded-postgres.js';
import { applyMigrations, resolveMigrationsFolder } from './database/migrations.js';
import { createPostgresNotifications } from './database/notifications.js';
import * as log from './logger.js';
import * as schema from './schema.js';

type DatabaseConfig = Pick<JianGatewayConfig, 'DATABASE_URL' | 'DATABASE_DIR' | 'DATABASE_PORT'>;
type EmbeddedPostgres = Awaited<ReturnType<typeof startEmbeddedPostgres>>;

export type JianDatabase = ReturnType<typeof drizzle<typeof schema>>;
export type JianTransaction = Parameters<Parameters<JianDatabase['transaction']>[0]>[0];
export type Database = ReturnType<typeof createDatabase>;

/**
 * Use DATABASE_URL when configured. Otherwise this app owns a bundled PostgreSQL server
 * on loopback. The returned lifecycle belongs to the caller that created it.
 */
export function createDatabase(config: DatabaseConfig) {
  return createPostgresDatabase(config, schema, () => ({
    migrationsFolder: resolveMigrationsFolder(import.meta.url),
    migrationsSchema: 'jian_migrations',
  }));
}

/** Bind the PostgreSQL lifecycle to a schema and its journal. Legacy fixtures use their own. */
export function createPostgresDatabase<Schema extends Record<string, unknown>>(
  config: DatabaseConfig,
  tables: Schema,
  migrationConfig: () => MigrationConfig,
) {
  const embeddedConfig = config.DATABASE_URL
    ? undefined
    : { directory: resolve(config.DATABASE_DIR), port: config.DATABASE_PORT };
  const connectionString = config.DATABASE_URL ?? embeddedConnectionString(config.DATABASE_PORT);
  log.info('Configuring database connection', { mode: embeddedConfig ? 'embedded' : 'external' });

  const pool = new Pool({ connectionString });
  pool.on('error', (err: NodeJS.ErrnoException) => {
    log.error('PostgreSQL idle connection failed', { code: err.code, message: err.message });
  });

  const db = drizzle(pool, { schema: tables, casing: 'snake_case' });
  const notifications = createPostgresNotifications(connectionString);

  let embeddedServer: EmbeddedPostgres | undefined;
  let startup: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;

  async function start() {
    if (embeddedConfig) {
      // Track ownership before creating the database, so a failed admin query still leaves
      // shutdown able to stop the PostgreSQL process we started.
      embeddedServer ??= await startEmbeddedPostgres(embeddedConfig);
      await ensureEmbeddedDatabase(embeddedConfig.port);
    }
    await applyMigrations(pool, migrationConfig());
  }

  async function close() {
    await startup?.catch(() => {});
    log.info('Closing database connections');

    try {
      try {
        await notifications.close();
      } finally {
        await pool.end();
      }
    } finally {
      await embeddedServer?.stop();
    }

    log.info('Database connections closed');
  }

  return {
    db,
    subscribeGatewayEvents(topic: string, wake: () => void) {
      return notifications.subscribe(topic, wake);
    },
    migrate() {
      if (shutdown) return Promise.reject(new Error('The Gateway database is closing.'));
      startup ??= start().catch((err: unknown) => {
        startup = undefined;
        throw err;
      });
      return startup;
    },
    close() {
      shutdown ??= close();
      return shutdown;
    },
  };
}
