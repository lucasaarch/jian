/**
 * Database fixture for the retired Gateway. Its schema and migration chain describe public
 * tables and are used only by the legacy composition and its regression tests.
 */
import type { JianGatewayConfig } from '#gateway/config.js';
import { resolveMigrationsFolder } from '#gateway/database/migrations.js';
import { createPostgresDatabase } from '#gateway/database.js';
import * as schema from './schema.js';

export function resolveLegacyMigrationsFolder() {
  return resolveMigrationsFolder(import.meta.url, 'tests/fixtures/legacy/migrations');
}

export function createLegacyDatabase(config: JianGatewayConfig) {
  return createPostgresDatabase(config, schema, () => ({
    migrationsFolder: resolveLegacyMigrationsFolder(),
  }));
}

export type LegacyDatabase = ReturnType<typeof createLegacyDatabase>;
export type LegacyJianDatabase = LegacyDatabase['db'];
