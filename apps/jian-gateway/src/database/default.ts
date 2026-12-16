/** Configure the process's PostgreSQL client, lifecycle, and active migration journal. */
import { config } from '../config.js';
import * as schema from '../schema.js';
import { resolveMigrationsFolder } from './migrations.js';
import { createPostgresDatabase } from './postgres.js';

export const processDatabase = createPostgresDatabase(config, schema, () => ({
  migrationsFolder: resolveMigrationsFolder(import.meta.url),
  migrationsSchema: 'jian_migrations',
}));

export const db = processDatabase.db;

export type Database = typeof processDatabase;
export type JianDatabase = typeof db;
export type JianTransaction = Parameters<Parameters<JianDatabase['transaction']>[0]>[0];
