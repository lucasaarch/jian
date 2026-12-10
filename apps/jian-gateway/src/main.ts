import { createJianContainer } from './container.js';
import { GracefulShutdown } from './core/graceful-shutdown.js';
import type { JianGateway } from './core/jian-gateway.js';
import { config } from './platform/config/config.js';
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

try {
  await gateway.start();
} catch (error) {
  logger.error('Failed to start Jian Gateway', { err: error });
  await gracefulShutdown.shutdown('SIGTERM');
  await container.dispose();
  process.exitCode = 1;
}
