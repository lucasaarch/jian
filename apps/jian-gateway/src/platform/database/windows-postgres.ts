import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, win32 } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
type Execute = (file: string, args: string[]) => Promise<unknown>;

export function bundledWindowsPostgres(directory: string, port: number) {
  const require = createRequire(import.meta.url);
  const embeddedRequire = createRequire(require.resolve('embedded-postgres'));
  const distribution = embeddedRequire.resolve('@embedded-postgres/windows-x64');
  const pgCtl = join(dirname(distribution), '..', 'native', 'bin', 'pg_ctl.exe');
  return new WindowsPostgres(pgCtl, directory, port);
}

export class WindowsPostgres {
  constructor(
    private readonly executable: string,
    private readonly directory: string,
    private readonly port: number,
    private readonly execute: Execute = (file, args) =>
      exec(file, args, { windowsHide: true, timeout: 25_000 }),
  ) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('Invalid port for embedded PostgreSQL.');
    }
  }

  async start(): Promise<void> {
    // PostgreSQL's own Windows launcher creates a restricted process even when
    // the parent (for example a GitHub runner) is elevated. Bind loopback only.
    await this.execute(this.executable, [
      'start',
      '-D',
      this.directory,
      '-l',
      win32.join(this.directory, 'pg_ctl.log'),
      '-o',
      `-h 127.0.0.1 -p ${this.port}`,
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
