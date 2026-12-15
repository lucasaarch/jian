import { createJianContainer } from './container.js';
import { GracefulShutdown } from './core/graceful-shutdown.js';
import type { JianGateway } from './core/jian-gateway.js';
import { config } from './platform/config/config.js';
import type { JianHttpServer } from './platform/http/jian-http-server.js';
import type { JianLogger } from './platform/logging/jian-logger.js';
import type { MasterKeyring } from './platform/security/master-keyring.js';

const container = createJianContainer(config);

const gateway = container.resolve<JianGateway>('jianGateway');
const logger = container.resolve<JianLogger>('logger');
const masterKeyring = container.resolve<MasterKeyring>('masterKeyring');
if (masterKeyring.source === 'os-keyring') {
  logger.info(
    masterKeyring.generatedLocalKey
      ? 'Generated the local master key in the operating system keyring'
      : 'Loaded the local master key from the operating system keyring',
    { service: 'jian-gateway', account: 'master-key' },
  );
}
const gracefulShutdown = new GracefulShutdown(gateway, logger);

const desktop = (
  process as NodeJS.Process & {
    parentPort?: {
      on(event: 'message', listener: (message: { data: unknown }) => void): void;
      off(event: 'message', listener: (message: { data: unknown }) => void): void;
      postMessage(message: unknown): void;
    };
  }
).parentPort;

// A stop can arrive while pg_ctl is still starting. Finish acquiring resources
// before disposing them, and never report readiness after a stop request.
let stopping = false;
let requestStop!: (signal: NodeJS.Signals) => void;
const stopped = new Promise<NodeJS.Signals>((resolve) => {
  requestStop = (signal) => {
    stopping = true;
    resolve(signal);
  };
});

function onMessage({ data }: { data: unknown }) {
  if (data === 'stop') requestStop('SIGTERM');
}
process.on('SIGINT', requestStop);
process.on('SIGTERM', requestStop);
desktop?.on('message', onMessage);

try {
  await gateway.start();
  if (desktop && !stopping) {
    desktop.postMessage({
      type: 'ready',
      address: container.resolve<JianHttpServer>('httpServer').address,
    });
  }
} catch (error) {
  logger.error('Failed to start Jian Gateway', { err: error });
  process.exitCode = 1;
  requestStop('SIGTERM');
  desktop?.postMessage({ type: 'startup-error' });
}

const signal = await stopped;
await gracefulShutdown.shutdown(signal);
await container.dispose();
if (desktop) {
  desktop.off('message', onMessage);
  // Electron's utility process can stay alive on IPC handles after cleanup.
  process.exit(process.exitCode ?? 0);
}
