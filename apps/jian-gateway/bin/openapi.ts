import { createJianApp } from '#gateway/app.js';
import { readConfig } from '#gateway/config.js';

const config = readConfig();

if (process.argv.includes('--desktop-contract')) {
  // Keep generating the existing Desktop types while the endpoints move to app.ts.
  const { createLegacyApp } = await import('./legacy-app.js');
  const { gateway, httpServer } = createLegacyApp({
    ...config,
    JIAN_REDIS_URL: undefined,
    JIAN_REPLICA_URL: undefined,
    JIAN_MASTER_KEY: Buffer.alloc(32).toString('base64'),
  });
  try {
    process.stdout.write(`${JSON.stringify(await httpServer.openapi(), null, 2)}\n`);
  } finally {
    await gateway.stop('SIGTERM');
  }
} else {
  const app = createJianApp(config);
  try {
    process.stdout.write(`${JSON.stringify(await app.openapi(), null, 2)}\n`);
  } finally {
    await app.stop('SIGTERM');
  }
}
