import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JianLogger } from '../../src/platform/logging/jian-logger.js';

describe('JianLogger', () => {
  let temporaryDirectory: string | undefined;

  afterEach(async () => {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
      temporaryDirectory = undefined;
    }
  });

  it('redacts credential fields while keeping useful structured context', async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'jian-logger-'));
    const outputPath = join(temporaryDirectory, 'gateway.log');
    const logger = new JianLogger({
      config: {
        HOST: '127.0.0.1',
        PORT: 4311,
        TENANCY_MODE: 'local',
        CLOUD_PROVISIONING_TOKEN: undefined,
        JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        DATABASE_URL: undefined,
        DATABASE_DIR: './data/postgres',
        DATABASE_PORT: 54321,
        LOG_LEVEL: 'info',
      },
      destination: outputPath,
    });

    logger.info('Connected to database', {
      databaseUrl: 'postgres://agent:secret@db.example/jian',
      password: 'secret',
      databaseMode: 'external',
    });
    logger.instance.info({ details: { value: 'kept', msg: 'Nested value' } });
    logger.flush();

    const output = await readFile(outputPath, 'utf8');
    expect(output).toContain('Connected to database');
    expect(output).toContain('external');
    expect(output).not.toContain('secret');
    expect(output).not.toContain('db.example');
    const entries = output
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(Object.keys(entries[0])).toEqual([
      'level',
      'time',
      'msg',
      'databaseUrl',
      'password',
      'databaseMode',
    ]);
    expect(entries[0].level).toBe('info');
    expect(entries[0].time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/);
    expect(entries[1]).toMatchObject({ details: { value: 'kept', msg: 'Nested value' } });
  });
});
