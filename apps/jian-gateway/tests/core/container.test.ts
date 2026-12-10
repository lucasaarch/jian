import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createJianContainer } from '../../src/container.js';
import { JianGateway } from '../../src/core/jian-gateway.js';
import type { JianGatewayConfig } from '../../src/platform/config/config.js';

describe('Jian dependency container', () => {
  let databaseDirectory: string | undefined;

  afterEach(async () => {
    if (databaseDirectory) await rm(databaseDirectory, { recursive: true, force: true });
    databaseDirectory = undefined;
  });

  it('resolves the complete gateway graph with production registrations', async () => {
    databaseDirectory = await mkdtemp(join(tmpdir(), 'jian-container-db-'));
    const config: JianGatewayConfig = {
      HOST: '127.0.0.1',
      PORT: 4311,
      TENANCY_MODE: 'local',
      CLOUD_PROVISIONING_TOKEN: undefined,
      JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      DATABASE_URL: undefined,
      DATABASE_DIR: databaseDirectory,
      DATABASE_PORT: 54321,
      LOG_LEVEL: 'silent',
    };
    const container = createJianContainer(config);

    expect(container.resolve<JianGateway>('jianGateway')).toBeInstanceOf(JianGateway);
    await container.dispose();
  });
});
