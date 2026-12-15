import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { recoverEmbeddedServer } from './embedded-recovery.js';

const exec = promisify(execFile);
type Execute = (file: string, args: string[]) => Promise<unknown>;

export function bundledPostgres(directory: string, port: number) {
  const require = createRequire(import.meta.url);
  const embeddedRequire = createRequire(require.resolve('embedded-postgres'));
  const distribution = embeddedRequire.resolve(
    `@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`,
  );
  const pgCtl = join(
    dirname(distribution),
    '..',
    'native',
    'bin',
    process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl',
  );
  return new BundledPostgres(pgCtl, directory, port);
}

export class BundledPostgres {
  constructor(
    private readonly executable: string,
    private readonly directory: string,
    private readonly port: number,
    private readonly execute: Execute = (file, args) =>
      exec(file, args, {
        windowsHide: true,
        timeout: process.platform === 'win32' && file.endsWith('initdb.exe') ? 60_000 : 25_000,
      }),
  ) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('Invalid port for embedded PostgreSQL.');
    }
  }

  async initialise(password: string): Promise<void> {
    const temp = await mkdtemp(join(tmpdir(), 'jian-initdb-'));
    try {
      const file = join(temp, 'password');
      await writeFile(file, `${password}\n`, { mode: 0o600 });
      await this.execute(
        join(dirname(this.executable), process.platform === 'win32' ? 'initdb.exe' : 'initdb'),
        [
          '-D',
          this.directory,
          '--auth=scram-sha-256',
          '--username=postgres',
          `--pwfile=${file}`,
          '--encoding=UTF8',
          '--lc-messages=C',
          ...(process.platform === 'win32' ? ['--locale=C'] : []),
        ],
      );
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  recover(password: string) {
    return recoverEmbeddedServer(this.directory, password, async () => {
      await this.execute(this.executable, ['stop', '-D', this.directory, '-m', 'smart', '-W']);
    });
  }

  async start(): Promise<void> {
    // pg_ctl gives the gateway sole ownership of shutdown. Importing the JS launcher
    // installs a competing signal handler that stops the database before the pool drains.
    // On Windows pg_ctl also runs the server with a restricted token.
    await this.execute(this.executable, [
      'start',
      '-D',
      this.directory,
      '-l',
      join(this.directory, 'pg_ctl.log'),
      '-o',
      `-h 127.0.0.1 -p ${this.port} -c jian.gateway_pid=${process.pid}`,
      '-w',
      '-t',
      '20',
    ]);
  }

  async stop(): Promise<void> {
    await this.execute(this.executable, [
      'stop',
      '-D',
      this.directory,
      '-m',
      'fast',
      '-w',
      '-t',
      '20',
    ]);
  }
}
