import { asValue } from 'awilix';
import { createJianContainer } from './container.js';
import { config } from './platform/config/config.js';
import type { JianHttpServer } from './platform/http/jian-http-server.js';

const container = createJianContainer({
  ...config,
  LOG_LEVEL: 'silent',
  JIAN_REDIS_URL: undefined,
  JIAN_REPLICA_URL: undefined,
  JIAN_MASTER_KEY: Buffer.alloc(32).toString('base64'),
});
// Register the production controllers without opening a database or a listening socket.
container.register('database', asValue({ db: undefined }));
const server = container.resolve<JianHttpServer>('httpServer');
try {
  process.stdout.write(`${JSON.stringify(await server.openapi(), null, 2)}\n`);
} finally {
  await server.stop('SIGTERM');
  await container.dispose();
}
