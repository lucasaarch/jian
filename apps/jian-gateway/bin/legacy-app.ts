/**
 * Composition for regression tests and the Desktop's existing protocol during the migration.
 * The application process starts from src/app.ts.
 */

import {
  createLegacyDatabase,
  type LegacyDatabase,
} from '#gateway/platform/database/legacy-database.js';
import type { JianGatewayConfig } from '../src/config.js';
import { createGateway, type GatewayOverrides } from '../src/gateway.js';
import { createAgentEndpoints } from '../src/http/handlers/agents.js';
import { createLegacyAgents } from '../src/platform/database/legacy-agents.js';
import { registerRoutes } from '../src/routes.js';

type LegacyDependencies = GatewayOverrides & { database?: LegacyDatabase };

/**
 * Prepare the app with a database pool. Tests can supply a migrated database to share across
 * app instances. In that case the caller owns the pool and decides when to close it.
 */
export function createLegacyApp(config: JianGatewayConfig, dependencies: LegacyDependencies = {}) {
  const { database: suppliedDatabase, ...overrides } = dependencies;
  const database = suppliedDatabase ?? createLegacyDatabase(config);

  const agents = createLegacyAgents(database.db);
  const endpoints = createAgentEndpoints(agents);

  return createGateway(config, {
    ...overrides,
    database,
    ownsDatabase: !suppliedDatabase,
    readAgents: agents,
    registerAppRoutes: (app) => registerRoutes(app, { agents: endpoints }),
  });
}
