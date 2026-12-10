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
gracefulShutdown.install();

const desktop = (
  process as NodeJS.Process & {
    parentPort?: {
      on(event: 'message', listener: (message: { data: unknown }) => void): void;
      off(event: 'message', listener: (message: { data: unknown }) => void): void;
      postMessage(message: unknown): void;
    };
  }
).parentPort;

try {
  await gateway.start();
  if (desktop) {
    const onMessage = ({ data }: { data: unknown }) => {
      if (data === 'stop') {
        void gracefulShutdown.shutdown('SIGTERM').finally(async () => {
          await container.dispose();
          desktop.off('message', onMessage);
        });
      }
    };
    desktop.on('message', onMessage);
    desktop.postMessage({
      type: 'ready',
      address: container.resolve<JianHttpServer>('httpServer').address,
    });
  }
} catch (error) {
  logger.error('Failed to start Jian Gateway', { err: error });
  desktop?.postMessage({ type: 'startup-error' });
  await gracefulShutdown.shutdown('SIGTERM');
  await container.dispose();
  process.exitCode = 1;
}
