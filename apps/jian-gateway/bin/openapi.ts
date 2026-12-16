import { createJianApp } from '#gateway/app.js';
import { readConfig } from '#gateway/config.js';

const config = readConfig();
const app = createJianApp(config);

try {
  const active = await app.openapi();
  if (process.argv.includes('--desktop-contract')) {
    // Desktop still uses the unmigrated endpoints. Prefer the active schema wherever
    // a route has moved so the generated contract tracks the live implementation.
    const { createLegacyApp } = await import('./legacy-app.js');
    const { gateway, httpServer } = createLegacyApp({
      ...config,
      TENANCY_MODE: 'local',
      JIAN_REDIS_URL: undefined,
      JIAN_MASTER_KEY: Buffer.alloc(32).toString('base64'),
    });
    try {
      const legacy = await httpServer.openapi();
      const legacyComponents = 'components' in legacy ? legacy.components : undefined;
      const activeComponents = 'components' in active ? active.components : undefined;
      const paths: Record<string, object | undefined> = { ...legacy.paths };
      for (const [path, operations] of Object.entries(active.paths ?? {})) {
        paths[path] = { ...paths[path], ...operations };
      }
      process.stdout.write(
        `${JSON.stringify(
          {
            ...legacy,
            paths,
            components: {
              ...legacyComponents,
              schemas: { ...legacyComponents?.schemas, ...activeComponents?.schemas },
            },
          },
          null,
          2,
        )}\n`,
      );
    } finally {
      await gateway.stop('SIGTERM');
    }
  } else {
    process.stdout.write(`${JSON.stringify(active, null, 2)}\n`);
  }
} finally {
  await app.stop('SIGTERM');
}
