import { readFile, realpath } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';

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
export async function recoverEmbeddedServer(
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
