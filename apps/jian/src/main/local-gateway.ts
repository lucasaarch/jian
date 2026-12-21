import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { app, type UtilityProcess, utilityProcess } from 'electron';
import type { GatewayState } from '../shared/desktop';
import { LocalLog } from './local-log';

const RETRY_MS = [1_000, 5_000, 15_000, 60_000] as const;
// On Windows, creating the first database can take more than 30 seconds before migrations.
const START_TIMEOUT_MS = process.platform === 'win32' ? 90_000 : 30_000;
const STOP_TIMEOUT_MS = 30_000;
const RESTART_TIMEOUT_MS = START_TIMEOUT_MS + STOP_TIMEOUT_MS + 3_000;

export class LocalGateway {
  readonly token = randomBytes(32).toString('base64url');
  address: string | undefined;
  private gatewayState: GatewayState = 'starting';
  private readonly log = new LocalLog();
  private child: UtilityProcess | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private paused = false;
  private failures = 0;
  private logOpen: Promise<void> | undefined;
  private readonly readyWaiters = new Set<{
    resolve(): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(private readonly onStateChange: (state: GatewayState) => void) {}

  get state(): GatewayState {
    return this.gatewayState;
  }

  private setState(state: GatewayState): void {
    if (this.gatewayState === state) return;
    this.gatewayState = state;
    this.onStateChange(state);
  }

  start(): Promise<void> {
    if (this.child || this.paused) return Promise.resolve();
    this.starting ??= this.launch()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Gateway failed to launch.';
        this.log.write(`${message}\n`, 'stderr');
        this.scheduleRestart();
      })
      .finally(() => {
        this.starting = undefined;
      });
    return this.starting;
  }

  private async launch(): Promise<void> {
    this.setState('starting');
    this.logOpen ??= this.log.open().catch(() => {});
    await this.logOpen;
    const databasePort = await freePort();
    if (this.paused) return;
    const root = app.isPackaged
      ? join(process.resourcesPath, 'gateway')
      : resolve(app.getAppPath(), '../jian-gateway');
    const entry = join(root, 'dist', 'src', 'main.js');
    const env = { ...process.env };
    delete env.DATABASE_URL;
    delete env.JIAN_REDIS_URL;
    delete env.JIAN_REPLICA_URL;
    delete env.NODE_OPTIONS;
    this.log.started(app.getVersion());
    const child = utilityProcess.fork(entry, [], {
      serviceName: 'Jian local gateway',
      cwd: dirname(entry),
      stdio: 'pipe',
      env: {
        ...env,
        HOST: '127.0.0.1',
        PORT: '0',
        DATABASE_PORT: String(databasePort),
        DATABASE_DIR: join(app.getPath('userData'), 'gateway', 'postgres'),
        TENANCY_MODE: 'local',
        JIAN_LOCAL_ACCESS_TOKEN: this.token,
      },
    });
    this.child = child;
    const deadline = setTimeout(() => {
      this.log.write('The local gateway did not become ready in time.\n', 'stderr');
      void this.stopChild(child).catch(() => {});
    }, START_TIMEOUT_MS);
    deadline.unref();
    child.stdout
      ?.setEncoding('utf8')
      .on('data', (chunk: string) => this.log.write(chunk, 'stdout'));
    child.stderr
      ?.setEncoding('utf8')
      .on('data', (chunk: string) => this.log.write(chunk, 'stderr'));
    child.on('message', (message: unknown) => {
      if (
        this.child !== child ||
        this.paused ||
        !message ||
        typeof message !== 'object' ||
        !('type' in message) ||
        message.type !== 'ready' ||
        !('address' in message) ||
        typeof message.address !== 'string' ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(message.address)
      )
        return;
      clearTimeout(deadline);
      this.address = message.address;
      this.setState('ready');
      this.resolveReadyWaiters();
      this.failures = 0;
    });
    child.on('exit', (code) => {
      clearTimeout(deadline);
      this.log.write(
        `Local gateway process exited with code ${code}.\n`,
        code === 0 ? 'stdout' : 'stderr',
      );
      if (this.child !== child) return;
      this.child = undefined;
      this.address = undefined;
      this.rejectReadyWaiters(
        new Error(
          'The local gateway process exited before it became ready. Open gateway logs for details.',
        ),
      );
      if (!this.paused) this.scheduleRestart();
    });
  }

  private scheduleRestart() {
    if (this.paused) return;
    this.setState('offline');
    clearTimeout(this.timer);
    const wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
    this.timer = setTimeout(() => void this.start(), wait);
    this.timer.unref();
  }

  async restart(): Promise<void> {
    this.log.write('Restart requested. Stopping the current local gateway.\n', 'stdout');
    await this.stop();
    this.failures = 0;
    this.paused = false;
    await this.start();
    await this.waitUntilReady();
    this.log.write('Local gateway restart completed.\n', 'stdout');
  }

  stop(): Promise<void> {
    this.paused = true;
    this.address = undefined;
    this.setState('offline');
    clearTimeout(this.timer);
    this.stopping ??= (async () => {
      await this.starting;
      if (this.child) await this.stopChild(this.child);
    })().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  private async stopChild(child: UtilityProcess): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let forced: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(force);
        clearTimeout(forced);
        resolve();
      };
      const force = setTimeout(() => {
        this.log.write(
          `Local gateway did not stop within ${STOP_TIMEOUT_MS} ms; terminating its process.\n`,
          'stderr',
        );
        child.kill();
        forced = setTimeout(() => {
          child.removeListener('exit', done);
          reject(new Error('The local gateway could not be stopped.'));
        }, 2_000);
      }, STOP_TIMEOUT_MS);
      child.once('exit', done);
      this.log.write('Requested a graceful local gateway shutdown.\n', 'stdout');
      try {
        child.postMessage('stop');
      } catch (error) {
        clearTimeout(force);
        this.log.write(
          'Could not send a graceful shutdown message; terminating the process.\n',
          'stderr',
        );
        child.kill();
        forced = setTimeout(() => {
          child.removeListener('exit', done);
          reject(error);
        }, 2_000);
      }
    });
  }

  private waitUntilReady(): Promise<void> {
    if (this.gatewayState === 'ready') return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiter = [...this.readyWaiters].find((item) => item.timer === timer);
        if (!waiter) return;
        this.readyWaiters.delete(waiter);
        reject(
          new Error(
            'The local gateway did not become ready in time. Open gateway logs for details.',
          ),
        );
        // Startup timeout begins a graceful stop. Keep the restart request pending through that
        // stop and its forced-termination window so a retry cannot race a live utility process.
      }, RESTART_TIMEOUT_MS);
      timer.unref();
      this.readyWaiters.add({ resolve, reject, timer });
    });
  }

  private resolveReadyWaiters() {
    for (const waiter of this.readyWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.readyWaiters.clear();
  }

  private rejectReadyWaiters(error: Error) {
    for (const waiter of this.readyWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.readyWaiters.clear();
  }
}

async function freePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address.');
  return address.port;
}
