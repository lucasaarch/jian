/**
 * Owns the PostgreSQL lifecycle for a schema and migration journal. Each database has
 * a connection pool, a notification listener and, when configured for embedded mode,
 * the PostgreSQL process started for its data directory.
 *
 * Connections and native executable lookup are deferred until startup. Shutdown closes the
 * notification listener and drains the pool before stopping embedded PostgreSQL, so the
 * embedded server never terminates sockets the Gateway is still using.
 */
import { resolve } from 'node:path';
import type { MigrationConfig } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { JianGatewayConfig } from '../config.js';
import * as log from '../logger.js';
import {
  embeddedConnectionString,
  ensureEmbeddedDatabase,
  startEmbeddedPostgres,
} from './embedded-postgres.js';
import { applyMigrations } from './migrations.js';
import { createPostgresNotifications } from './notifications.js';

type DatabaseConfig = Pick<JianGatewayConfig, 'DATABASE_URL' | 'DATABASE_DIR' | 'DATABASE_PORT'>;
type EmbeddedPostgres = Awaited<ReturnType<typeof startEmbeddedPostgres>>;

/** Bind the PostgreSQL lifecycle to a schema and its migration journal. */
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
    const migrations = migrationConfig();
    if (embeddedConfig) {
      // Track ownership before creating the database, so a failed admin query still leaves
      // shutdown able to stop the PostgreSQL process we started.
      embeddedServer ??= await startEmbeddedPostgres(embeddedConfig);
      await ensureEmbeddedDatabase(embeddedConfig.port);
    }
    await applyMigrations(pool, migrations);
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
