/**
 * Provides the retired Gateway's database interface while generating the Desktop contract.
 * The exporter registers routes and closes the pool without starting PostgreSQL.
 */
import type { JianGatewayConfig } from '#gateway/config.js';
import { createPostgresDatabase } from '#gateway/database/postgres.js';
import * as schema from './schema.js';

export function createLegacyDatabase(config: JianGatewayConfig) {
  return createPostgresDatabase(config, schema, () => {
    throw new Error('The retired Gateway is available for OpenAPI export only.');
  });
}

export type LegacyDatabase = ReturnType<typeof createLegacyDatabase>;
export type LegacyJianDatabase = LegacyDatabase['db'];
