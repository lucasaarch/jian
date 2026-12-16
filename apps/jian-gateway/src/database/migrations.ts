/**
 * Finds the migration journal shipped with the Gateway and serializes migration
 * runs across replicas sharing the same PostgreSQL database.
 */
import { existsSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationConfig } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';
import * as log from '../logger.js';

const migrationLock = 4_021_959_221;

/**
 * Source, tsc output, and Electron's unpacked resources place this module at different
 * depths. Walk upward to the migration journal so none depends on the working directory.
 */
export function resolveMigrationsFolder(
  moduleUrl: string,
  journalDirectory = 'migrations',
): string {
  let directory = dirname(fileURLToPath(moduleUrl));
  const root = parse(directory).root;

  while (true) {
    const migrationsFolder = join(directory, journalDirectory);
    if (existsSync(join(migrationsFolder, 'meta', '_journal.json'))) return migrationsFolder;
    if (directory === root) break;
    directory = dirname(directory);
  }

  throw new Error(`Could not locate the gateway migrations folder from ${moduleUrl}.`);
}

/**
 * Replicas may start together. Hold a session advisory lock while Drizzle checks the journal
 * and applies pending migrations on that same connection. Closing the session releases the
 * lock if an interrupted query prevents PostgreSQL from acknowledging the explicit unlock.
 */
export async function applyMigrations(pool: Pool, config: MigrationConfig) {
  const startedAt = Date.now();
  log.info('Applying database migrations');
  const connection = await pool.connect();

  try {
    await connection.query('SELECT pg_advisory_lock($1)', [migrationLock]);
    await migrate(drizzle(connection), config);
    log.info('Database migrations applied', { durationMs: Date.now() - startedAt });
  } catch (err) {
    log.error('Database migrations failed', { err });
    throw err;
  } finally {
    const unlocked = await connection.query('SELECT pg_advisory_unlock($1)', [migrationLock]).then(
      () => true,
      () => false,
    );
    connection.release(!unlocked);
  }
}
