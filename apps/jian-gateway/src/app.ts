/**
 * Composes the running Gateway. Tenant authentication precedes access to agents,
 * providers, conversations and model catalogs. Route metadata lives in routes.ts.
 *
 * Construction registers routes without connecting to other services. Startup prepares
 * PostgreSQL before listening, then advertises the listener if sharding is configured.
 * Shutdown drains HTTP before closing the database owned by this app.
 */
import type { JianGatewayConfig } from './config.js';
import { createCredentials } from './credentials.js';
import { createDatabase, type Database } from './database.js';
import { createAgentEndpoints, createAgents } from './features/agents.js';
import { createCatalogEndpoint } from './features/catalog.js';
import { createConversations } from './features/conversations/history.js';
import { createConversationEndpoints } from './features/conversations/history-http.js';
import { createTurnHttpEndpoints } from './features/conversations/turn-http.js';
import { createTurns } from './features/conversations/turns.js';
import { createDefaultsEndpoints } from './features/defaults.js';
import { createEventEndpoint } from './features/events.js';
import { createInference } from './features/inference/runner.js';
import { createModelEndpoints, createModels } from './features/models/catalog.js';
import {
  chatModelProviders,
  createProviderEndpoints,
  createProviders,
} from './features/providers/accounts.js';
import {
  createDeviceLoginEndpoints,
  createDeviceLogins,
} from './features/providers/device-login.js';
import { prepareLocalTenant, registerTenantAccess } from './features/tenants.js';
import { registerGatewayOpenApi } from './http/openapi.js';
import { createHttpServer } from './http/server.js';
import { info, warn } from './logger.js';
import { registerReplicas } from './replicas/http-admission.js';
import { registerRoutes } from './routes.js';

/**
 * Tests can borrow an existing migrated database. Only the app that creates a database owns
 * its shutdown, so serving a fixture through a second HTTP listener cannot close its pool.
 */
export function createJianApp(config: JianGatewayConfig, suppliedDatabase?: Database) {
  const database = suppliedDatabase ?? createDatabase(config);
  const http = createHttpServer();

  registerTenantAccess(http, config);
  const replicas = registerReplicas(http, config);
  const credentials = createCredentials(config);
  const providers = createProviders(database.db, credentials, config.TENANCY_MODE);
  const deviceLogins = createDeviceLogins(database.db, credentials, config.TENANCY_MODE);
  const models = createModels(providers, config.TENANCY_MODE);
  const inference = createInference(providers, {
    tenancyMode: config.TENANCY_MODE,
    estimateCost: models.estimateCost,
  });
  const conversations = createConversations(database.db, {
    suggestTitle: ({ tenantId, provider, accountId, modelId, prompt }) =>
      inference.generateTitle({
        tenantId,
        provider: chatModelProviders.parse(provider),
        accountId,
        modelId,
        messages: [{ role: 'user', content: prompt }],
      }),
  });
  const turns = createTurns(database, inference);
  const turnHttp = createTurnHttpEndpoints(turns);
  const events = createEventEndpoint(database);

  function stopStreams() {
    events.stop();
    turnHttp.stop();
  }

  http.addHook('preClose', async () => stopStreams());
  registerGatewayOpenApi(http);
  http.after(() => {
    registerRoutes(http, {
      health: async () => ({ status: 'ok' as const }),
      agents: createAgentEndpoints(createAgents(database.db)),
      catalog: createCatalogEndpoint(database.db),
      providers: createProviderEndpoints(providers),
      deviceLogins: createDeviceLoginEndpoints(deviceLogins),
      models: createModelEndpoints(models),
      defaults: createDefaultsEndpoints(database.db),
      events: events.endpoint,
      conversations: createConversationEndpoints(conversations),
      turns: turnHttp,
    });
  });

  let starting: Promise<string> | undefined;
  let stopping: Promise<void> | undefined;

  async function start() {
    info('Starting Jian Gateway');
    await database.migrate();
    if (config.TENANCY_MODE === 'local') await prepareLocalTenant(database.db);

    const address = await http.listen({ host: config.HOST, port: config.PORT });
    try {
      await replicas?.start();
    } catch (error) {
      await http.close();
      throw error;
    }
    deviceLogins.start(() => warn('Provider device login polling failed'));
    turns.startWorker();
    info('Jian Gateway started', { address });
    return address;
  }

  async function stop(signal: NodeJS.Signals) {
    await starting?.catch(() => {});
    info('Stopping Jian Gateway', { signal });

    stopStreams();
    try {
      await replicas?.drain();
      await deviceLogins.stop();
      await turns.stop();
      await http.close();
    } finally {
      if (!suppliedDatabase) await database.close();
    }

    info('Jian Gateway stopped');
  }

  return {
    database,
    start() {
      if (stopping) return Promise.reject(new Error('The Jian Gateway is closing.'));
      starting ??= start();
      return starting;
    },
    stop(signal: NodeJS.Signals) {
      stopping ??= stop(signal);
      return stopping;
    },
    async openapi() {
      await http.ready();
      return http.swagger();
    },
  };
}
