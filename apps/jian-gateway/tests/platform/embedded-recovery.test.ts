import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { bundledPostgres } from '../../src/platform/database/bundled-postgres.js';
import { embeddedDatabaseTimeout, reservePort } from './http/helpers.js';

it(
  'recovers an abandoned embedded cluster on a new port without interrupting clients or a live owner',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jian recovery '));
    const password = randomBytes(32).toString('hex');
    const port = await reservePort();
    const server = bundledPostgres(directory, port);
    const connect = async (port: number) => {
      const client = new Client({
        host: '127.0.0.1',
        user: 'postgres',
        database: 'postgres',
        password,
        port,
      });
      await client.connect();
      return client;
    };
    try {
      await server.initialise(password);
      // Let the owning process exit without stopping pg_ctl, as in an abrupt desktop exit.
      const module = new URL('../../src/platform/database/bundled-postgres.ts', import.meta.url);
      await promisify(execFile)(process.execPath, [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `import { bundledPostgres } from ${JSON.stringify(module.href)};
       await bundledPostgres(process.argv[1], Number(process.argv[2])).start();`,
        directory,
        String(port),
      ]);
      const nextPort = await reservePort();
      const replacement = bundledPostgres(directory, nextPort);
      const active = await connect(port);
      try {
        await expect(replacement.recover(password)).rejects.toThrow();
        await active.query('create table saved as select 42 as value');
      } finally {
        await active.end();
      }
      await expect(replacement.recover(password)).resolves.toBe(true);
      await replacement.start();
      await expect(server.recover(password)).rejects.toThrow();
      const resumed = await connect(nextPort);
      try {
        expect((await resumed.query('select value from saved')).rows).toEqual([{ value: 42 }]);
      } finally {
        await resumed.end();
      }
    } finally {
      if (existsSync(join(directory, 'postmaster.pid'))) await server.stop();
      await rm(directory, { recursive: true, force: true });
    }
  },
  embeddedDatabaseTimeout,
);
