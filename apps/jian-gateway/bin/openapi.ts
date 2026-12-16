/** Emit the same route contracts that the Gateway mounts in production. */
import { createJianApp } from '#gateway/app.js';

const app = createJianApp();

try {
  process.stdout.write(`${JSON.stringify(await app.openapi(), null, 2)}\n`);
} finally {
  await app.stop('SIGTERM');
}
