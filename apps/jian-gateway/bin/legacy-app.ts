/**
 * Composes archived routes for the Desktop's existing protocol during the migration.
 * The application process starts from src/app.ts.
 */

import { createLegacyDatabase } from '#gateway/platform/database/legacy-database.js';
import type { JianGatewayConfig } from '../src/config.js';
import { createGateway } from '../src/gateway.js';
import { createAgentEndpoints } from '../src/http/handlers/agents.js';
import { createLegacyAgents } from '../src/platform/database/legacy-agents.js';
import { registerRoutes } from '../src/routes.js';

export function createLegacyApp(config: JianGatewayConfig) {
  const database = createLegacyDatabase(config);

  const agents = createLegacyAgents(database.db);
  const endpoints = createAgentEndpoints(agents);

  return createGateway(config, {
    database,
    readAgents: agents,
    registerAppRoutes: (app) => registerRoutes(app, { agents: endpoints }),
  });
}
