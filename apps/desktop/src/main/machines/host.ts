import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { RemoteBrowserParams, RemoteBrowserResult } from '@jian/contracts';
import { app, powerSaveBlocker, type UtilityProcess, utilityProcess } from 'electron';
import { LOCAL_GATEWAY_ID } from '../../shared/bridge';
import type { FromWorkers, ToWorkers } from './messages';
import { RestartBackoff } from './restarts';
import type { WorkerHost, WorkerTarget } from './sharing';
import workerEntry from './worker-process?modulePath';

/** How long quitting waits for the workers' goodbyes before it ends their process, in ms. */
const QUIT_WAIT_MS = 5_000;

/**
 * Where the Computer Use helpers are. Packaged, in the app's resources, where electron-builder
 * puts packages/remote-core/native/bin for this OS; from source, that folder in the checkout,
 * where native/build-*.sh write them. Without them the worker offers the shell alone.
 */
function helpersDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'computer-helpers')
    : join(app.getAppPath(), '..', '..', 'packages', 'remote-core', 'native', 'bin');
}

/**
 * The workers' process, started with the first worker and started again if it ends on its own.
 * A worker serving a server gateway keeps the computer from suspending, so the server can
 * reach it with the window closed. A local worker and its gateway sleep together.
 */
export class UtilityWorkerHost implements WorkerHost {
  private child?: UtilityProcess;
  private readonly targets = new Map<string, WorkerTarget>();
  private readonly backoff = new RestartBackoff();
  private timer?: NodeJS.Timeout;
  private awake?: number;
  private quitting = false;

  constructor(
    private readonly events: {
      refused(gatewayId: string): void;
      /** An agent on the gateway began or ended using this computer; null when it ended. */
      using(gatewayId: string, kind: 'shell' | 'computer' | 'files' | null): void;
      /** The gateway wants the browser beside a conversation. */
      browser(gatewayId: string, params: RemoteBrowserParams): Promise<RemoteBrowserResult>;
    },
  ) {}

  start(gatewayId: string, target: WorkerTarget): void {
    this.targets.set(gatewayId, target);
    this.post({ type: 'start', gatewayId, target });
    this.keepAwake();
  }

  stop(gatewayId: string): void {
    if (!this.targets.delete(gatewayId)) return;
    this.child?.postMessage({ type: 'stop', gatewayId } satisfies ToWorkers);
    this.keepAwake();
  }

  async stopAll(): Promise<void> {
    this.quitting = true;
    clearTimeout(this.timer);
    this.targets.clear();
    this.keepAwake();
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const forced = setTimeout(() => {
        child.kill();
        resolve();
      }, QUIT_WAIT_MS);
      child.once('exit', () => {
        clearTimeout(forced);
        resolve();
      });
      child.postMessage({ type: 'stopAll' } satisfies ToWorkers);
    });
  }

  private post(message: ToWorkers): void {
    if (this.quitting) return;
    this.process().postMessage(message);
  }

  private process(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(workerEntry, [], {
      serviceName: 'Jian machines',
      // Each worker writes its own log; the process prints only what failed beyond them.
      stdio: ['ignore', 'ignore', 'pipe'],
      env: workerEnv(),
    });
    this.child = child;
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    child.on('message', (message: FromWorkers) => {
      if (message.type === 'refused') {
        this.targets.delete(message.gatewayId);
        this.keepAwake();
        this.events.refused(message.gatewayId);
      }
      if (message.type === 'using') this.events.using(message.gatewayId, message.kind);
      if (message.type === 'done') this.events.using(message.gatewayId, null);
      if (message.type === 'browser') {
        const { id } = message;
        void this.events
          .browser(message.gatewayId, message.params)
          .catch((failure: unknown): RemoteBrowserResult => ({ error: String(failure) }))
          .then((answer) => child.postMessage({ type: 'browser-answer', id, answer }));
      }
    });
    child.on('spawn', () => this.backoff.started());
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = undefined;
      // Whatever its workers were doing ended with them.
      for (const gatewayId of this.targets.keys()) this.events.using(gatewayId, null);
      if (this.quitting || this.targets.size === 0) return;
      this.timer = setTimeout(() => this.restart(), this.backoff.next());
    });
    child.postMessage({
      type: 'setup',
      helpers: helpersDir(),
      helperInstall: join(app.getPath('userData'), 'computer-helper'),
      data: app.getPath('userData'),
      logs: app.getPath('logs'),
      state: join(app.getPath('userData'), 'machines'),
      version: app.getVersion(),
    } satisfies ToWorkers);
    return child;
  }

  /** A new process takes up every worker the old one ran. */
  private restart(): void {
    for (const [gatewayId, target] of this.targets) this.post({ type: 'start', gatewayId, target });
  }

  private keepAwake(): void {
    const wanted = [...this.targets.keys()].some((id) => id !== LOCAL_GATEWAY_ID);
    if (wanted && this.awake === undefined) {
      this.awake = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!wanted && this.awake !== undefined) {
      powerSaveBlocker.stop(this.awake);
      this.awake = undefined;
    }
  }
}

/**
 * The app's environment without Electron's own variables: agents' shell commands inherit it,
 * and an ELECTRON_RUN_AS_NODE left there would change how any Electron app they start behaves.
 */
function workerEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('ELECTRON_')),
  );
}

/**
 * What registering this computer on the gateways came to, in the app's log folder beside each
 * worker's own log: the owner looks there when a machine does not show up.
 */
export function logMachines(message: string): void {
  const dir = app.getPath('logs');
  const line = `${new Date().toISOString()} ${message}\n`;
  void mkdir(dir, { recursive: true })
    .then(() => appendFile(join(dir, 'machines.log'), line, { mode: 0o600 }))
    .catch(() => {});
}
