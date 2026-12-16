/**
 * Opens the Gateway's HTTP listener and owns its shutdown sequence. The running
 * process imports its configuration and PostgreSQL client from their modules.
 * Test instances may use a separate database or borrow an already migrated one.
 */
import { config, type JianGatewayConfig } from './config.js';
import { processDatabase } from './database/default.js';
import { createDatabase, type Database } from './database.js';
import { prepareLocalTenant } from './features/tenants.js';
import { registerConversationRuntime } from './http/conversation-runtime.js';
import { registerDeviceLogins } from './http/handlers/device-login.js';
import { registerEventFeed } from './http/handlers/events.js';
import { registerModels } from './http/handlers/models.js';
import { registerGatewayOpenApi } from './http/openapi.js';
import { createHttpServer } from './http/server.js';
import { registerTenantAccess } from './http/tenant-access.js';
import { info, warn } from './logger.js';
import { registerReplicas } from './replicas/http-admission.js';
import { registerRoutes } from './routes.js';

export function createJianApp(settings: JianGatewayConfig = config, suppliedDatabase?: Database) {
  const scopedDatabase =
    suppliedDatabase ?? (settings === config ? undefined : createDatabase(settings));
  const database = scopedDatabase ?? processDatabase;
  const http = createHttpServer(settings, scopedDatabase?.db);

  registerTenantAccess(http, settings);
  const replicas = registerReplicas(http, settings);
  registerModels(http);
  registerDeviceLogins(http);
  registerConversationRuntime(http, database);
  registerEventFeed(http, database);

  function stopStreams() {
    http.eventFeed.stop();
    http.turnStreams.stop();
  }

  http.addHook('preClose', async () => stopStreams());
  registerGatewayOpenApi(http);
  http.after(() => registerRoutes(http));

  let starting: Promise<string> | undefined;
  let stopping: Promise<void> | undefined;

  async function start() {
    info('Starting Jian Gateway');
    await database.migrate();
    if (settings.TENANCY_MODE === 'local') await prepareLocalTenant(http.db);

    const address = await http.listen({ host: settings.HOST, port: settings.PORT });
    try {
      await replicas?.start();
    } catch (error) {
      await http.close();
      throw error;
    }
    http.deviceLogins.start(() => warn('Provider device login polling failed'));
    http.turns.startWorker();
    info('Jian Gateway started', { address });
    return address;
  }

  async function stop(signal: NodeJS.Signals) {
    await starting?.catch(() => {});
    info('Stopping Jian Gateway', { signal });

    stopStreams();
    try {
      await replicas?.drain();
      await http.deviceLogins.stop();
      await http.turns.stop();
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
