/**
 * Starts the bundled PostgreSQL server on loopback and recovers abandoned desktop
 * clusters. The database lifecycle owns the returned process until its pool drains.
 */
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client } from 'pg';
import * as log from '../logger.js';

type EmbeddedConfig = { directory: string; port: number };
type BundledPostgres = ReturnType<typeof createBundledPostgres>;

const embeddedPassword = 'jian-local-only';
const embeddedDatabaseName = 'jian';
const exec = promisify(execFile);
type Execute = (file: string, args: string[]) => Promise<unknown>;

export function embeddedConnectionString(port: number): string {
  const url = new URL('postgres://postgres@127.0.0.1');
  url.password = embeddedPassword;
  url.port = String(port);
  url.pathname = `/${embeddedDatabaseName}`;
  return url.toString();
}

export async function startEmbeddedPostgres({
  directory,
  port,
}: EmbeddedConfig): Promise<BundledPostgres> {
  const server = bundledPostgres(directory, port);
  log.info('Starting embedded PostgreSQL', { port });

  try {
    await access(join(directory, 'PG_VERSION'));
  } catch {
    await server.initialise(embeddedPassword);
  }

  if (await server.recover(embeddedPassword)) {
    log.info('Recovered embedded PostgreSQL after an interrupted shutdown');
  }
  await server.start();
  log.info('Embedded PostgreSQL started', { port });
  return server;
}

export async function ensureEmbeddedDatabase(port: number) {
  // Fresh clusters only have the default postgres database. Connect there until Jian's exists.
  const admin = new Client({
    database: 'postgres',
    user: 'postgres',
    password: embeddedPassword,
    host: '127.0.0.1',
    port,
  });
  await admin.connect();

  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      embeddedDatabaseName,
    ]);
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(embeddedDatabaseName)}`);
    }
  } finally {
    await admin.end();
  }
}

/** Resolve the distribution only when an embedded server is actually needed. */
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
  return createBundledPostgres(pgCtl, directory, port);
}

/**
 * Bind the pg_ctl executable and the cluster it owns. Keep each argument separate so paths
 * such as Windows user directories with spaces reach PostgreSQL intact.
 */
export function createBundledPostgres(
  executable: string,
  directory: string,
  port: number,
  execute: Execute = (file, args) =>
    exec(file, args, {
      windowsHide: true,
      timeout: process.platform === 'win32' && file.endsWith('initdb.exe') ? 60_000 : 25_000,
    }),
) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Invalid port for embedded PostgreSQL.');
  }

  async function initialise(password: string): Promise<void> {
    const temp = await mkdtemp(join(tmpdir(), 'jian-initdb-'));
    try {
      const file = join(temp, 'password');
      await writeFile(file, `${password}\n`, { mode: 0o600 });
      await execute(
        join(dirname(executable), process.platform === 'win32' ? 'initdb.exe' : 'initdb'),
        [
          '-D',
          directory,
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

  function recover(password: string) {
    return recoverEmbeddedServer(directory, password, async () => {
      await execute(executable, ['stop', '-D', directory, '-m', 'smart', '-W']);
    });
  }

  async function start(): Promise<void> {
    // pg_ctl gives the gateway sole ownership of shutdown. Importing the JS launcher
    // installs a competing signal handler that stops the database before the pool drains.
    // On Windows pg_ctl also runs the server with a restricted token.
    await execute(executable, [
      'start',
      '-D',
      directory,
      '-l',
      join(directory, 'pg_ctl.log'),
      '-o',
      `-h 127.0.0.1 -p ${port} -c jian.gateway_pid=${process.pid}`,
      '-w',
      '-t',
      '20',
    ]);
  }

  async function stop(): Promise<void> {
    await execute(executable, ['stop', '-D', directory, '-m', 'fast', '-w', '-t', '20']);
  }

  return { initialise, recover, start, stop };
}

async function readOptional(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

// pg_ctl detaches the server. A killed gateway can leave a healthy cluster on
// the previous port. Never remove PostgreSQL's lock, even when its PID looks stale.
async function recoverEmbeddedServer(
  directory: string,
  password: string,
  requestStop: () => Promise<void>,
) {
  const path = join(directory, 'postmaster.pid');
  const record = await readOptional(path);
  if (!record) return false;
  const [pid, data, , port, , host, , state] = record.split(/\r?\n/);
  if (!pid || !/^[1-9]\d*$/.test(pid) || !alive(Number(pid))) return false;
  if (
    !data ||
    !port ||
    !/^[1-9]\d*$/.test(port) ||
    Number(port) > 65535 ||
    host !== '127.0.0.1' ||
    state?.trim() !== 'ready' ||
    (await realpath(data)) !== (await realpath(directory))
  ) {
    throw new Error('The embedded PostgreSQL directory is busy.');
  }

  const opts = (await readOptional(join(directory, 'postmaster.opts')))?.trim();
  const launch = `"-h" "127.0.0.1" "-p" "${port}"`;
  const owner = opts?.match(/"-c" "jian\.gateway_pid=(\d+)"$/)?.[1];
  // Before the owner marker, only the single-instance desktop profile can
  // establish ownership of a server started by our bundled launcher.
  const legacy =
    !owner &&
    'parentPort' in process &&
    opts?.includes('@embedded-postgres') &&
    opts.endsWith(`"-D" "${data}" ${launch}`);
  if (
    !legacy &&
    (!owner ||
      !opts?.endsWith(`${launch} "-c" "jian.gateway_pid=${owner}"`) ||
      alive(Number(owner)))
  ) {
    throw new Error('Another process owns the embedded PostgreSQL directory.');
  }

  const client = new Client({
    host,
    port: Number(port),
    user: 'postgres',
    password,
    database: 'postgres',
    connectionTimeoutMillis: 2500,
    query_timeout: 2500,
  });
  // Another launch or a manual shutdown may close this probe while it is waiting.
  let disconnected = false;
  client.on('error', () => {
    disconnected = true;
  });
  await client.connect();
  try {
    // Hold the recovery lock through the stop request. Concurrent launches
    // must never both issue pg_ctl stop against the same directory.
    const {
      rows: [server],
    } = await client.query<{
      directory: string;
      owner: string | null;
      exclusive: boolean;
      idle: boolean;
    }>(`SELECT current_setting('data_directory') AS directory,
        current_setting('jian.gateway_pid', true) AS owner,
        pg_try_advisory_lock(4021959222) AS exclusive,
        NOT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()) AS idle`);
    if (
      !server?.exclusive ||
      !server.idle ||
      server.owner !== (owner ?? null) ||
      normalize(server.directory) !== normalize(data) ||
      (await readOptional(path)) !== record ||
      disconnected
    ) {
      throw new Error('The embedded PostgreSQL server is still in use.');
    }
    await requestStop();
  } finally {
    await client.end();
  }
  // Smart shutdown waits for the check connection too, so release it before waiting.
  for (let i = 0; i < 100; i++) {
    if ((await readOptional(path)) === undefined) return true;
    await delay(50);
  }
  throw new Error('The previous embedded PostgreSQL server is still shutting down.');
}
