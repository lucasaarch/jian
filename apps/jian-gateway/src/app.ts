/**
 * Opens the Gateway's HTTP listener and owns its shutdown sequence. The running
 * process imports its configuration and PostgreSQL client from their modules.
 */
import { config } from './config.js';
import { processDatabase } from './database/default.js';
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

export function createJianApp() {
  const http = createHttpServer();

  registerTenantAccess(http);
  const replicas = registerReplicas(http);
  registerModels(http);
  registerDeviceLogins(http);
  registerConversationRuntime(http, processDatabase);
  registerEventFeed(http, processDatabase);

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
    await processDatabase.migrate();
    if (config.TENANCY_MODE === 'local') await prepareLocalTenant(http.db);

    const address = await http.listen({ host: config.HOST, port: config.PORT });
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
      await processDatabase.close();
    }

    info('Jian Gateway stopped');
  }

  return {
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
