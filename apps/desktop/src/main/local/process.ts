import { join } from 'node:path';
import type { InspectionCapture } from '@jian/browser-core';
import {
  type BrowserActionResult,
  nativeBrowserActSchema,
  nativeBrowserCancelSchema,
  nativeBrowserRequestSchema,
  type PageInspectionInput,
} from '@jian/contracts';
import { gatewayApiVersion } from '@jian/remote-core';
import { app, Notification, type UtilityProcess, utilityProcess } from 'electron';
import { browserErrorMessage } from '../browser-error';
import { thisComputer } from '../machines/identity';
import { stablePort } from './address';
import type { LocalCredentials } from './credentials';
import { LocalLog } from './log';

/** How long a crashed gateway waits before it is started again, growing to a minute. */
const RETRY_MS = [1_000, 5_000, 15_000, 60_000];

type Listener = (url: string | undefined) => void;
/** Why the gateway could not start, in its last words; undefined once it listens again. */
type Failed = (reason: string | undefined) => void;

/**
 * The gateway this computer runs for its owner, in a Node process of the app's own: started
 * with the app, started again if it ends, stopped when the app quits, on the same port every
 * time; `listener` hears when it listens and when it ended, `failed` why it ended before it
 * ever listened. Everything it writes goes to local-gateway.log in the app's log folder.
 */
export class LocalGateway {
  private child?: UtilityProcess;
  private failures = 0;
  private stopping = false;
  private timer?: NodeJS.Timeout;
  private readonly log = new LocalLog();
  private logOpen?: Promise<void>;
  private readonly inspections = new Map<string, AbortController>();
  private localMachineId?: string;

  constructor(
    private readonly credentials: LocalCredentials,
    private readonly listener: Listener,
    private readonly failed: Failed = () => {},
    private readonly browser?: {
      inspect(
        scope: { profileId: string; sessionId: string },
        input: PageInspectionInput,
        signal: AbortSignal,
      ): Promise<InspectionCapture>;
      act(
        scope: { profileId: string; sessionId: string },
        input: unknown,
        signal: AbortSignal,
      ): Promise<BrowserActionResult<Buffer>>;
    },
    localMachineId?: string,
  ) {
    this.localMachineId = localMachineId;
  }

  /** Keeps legacy This computer session ids aligned when the app has finished loading them. */
  setLocalMachineId(machineId: string | null): void {
    this.localMachineId = machineId ?? undefined;
    this.child?.postMessage({
      type: 'local-machine-id',
      machineId: this.localMachineId ?? null,
    });
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.logOpen ??= this.log.open().catch(() => {});
    await this.logOpen;
    this.log.started(app.isPackaged ? app.getVersion() : 'from source');
    const [{ port, moved }, computer] = await Promise.all([stablePort(), thisComputer()]);
    if (moved) announceMove();
    const { entry, cwd, execArgv } = launch();
    const child = utilityProcess.fork(entry, [], {
      cwd,
      execArgv,
      serviceName: 'Jian gateway',
      stdio: 'pipe',
      env: {
        ...process.env,
        JIAN_LOCAL_COMPUTER: computer.name,
        JIAN_LOCAL_SYSTEM: computer.system,
        JIAN_LOCAL_DIR: join(app.getPath('userData'), 'gateway'),
        // All of it, not only the gateway's folder: the app's credentials and the browser's logins
        // sit beside that folder, and agents work in the owner's home around them.
        JIAN_APP_DATA: app.getPath('userData'),
        JIAN_API_TOKEN: this.credentials.token,
        JIAN_MASTER_KEY: this.credentials.masterKey,
        ...(this.localMachineId ? { JIAN_LOCAL_MACHINE_ID: this.localMachineId } : {}),
        PORT: String(port),
        // Where the owner's browser comes back to after a GitHub or MCP sign-in.
        JIAN_PUBLIC_URL: `http://127.0.0.1:${port}`,
        JIAN_VERSION: app.isPackaged ? gatewayApiVersion(app.getVersion()) : '',
      },
    });
    this.child = child;
    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const cancel = nativeBrowserCancelSchema.safeParse(message);
      if (cancel.success) {
        this.inspections.get(cancel.data.id)?.abort();
        return;
      }
      const inspection = nativeBrowserRequestSchema.safeParse(message);
      const action = inspection.success ? undefined : nativeBrowserActSchema.safeParse(message);
      const request = inspection.success ? inspection.data : action?.data;
      if (!request || !this.browser) return;
      const scope = { profileId: request.profileId, sessionId: request.sessionId };
      const controller = new AbortController();
      this.inspections.set(request.id, controller);
      const answer = (reply: Record<string, unknown>) => {
        if (this.child === child)
          child.postMessage({ type: 'browser:result', id: request.id, ...reply });
      };
      const work = inspection.success
        ? this.browser.inspect(scope, inspection.data.input, controller.signal).then((capture) =>
            answer({
              capture: {
                screenshot: Buffer.from(capture.screenshot).toString('base64'),
                archive: Buffer.from(capture.archive).toString('base64'),
                snapshot: capture.snapshot,
              },
            }),
          )
        : this.browser.act(scope, request.input, controller.signal).then((acted) =>
            answer({
              acted: {
                ...acted,
                screenshot: acted.screenshot ? acted.screenshot.toString('base64') : null,
              },
            }),
          );
      void work
        .catch((error) =>
          answer({
            error: browserErrorMessage(error, 'Native browser action failed'),
          }),
        )
        .finally(() => this.inspections.delete(request.id));
    });

    let buffer = '';
    let listened = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      this.log.write(chunk.toString('utf8'));
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const url = listening(line);
        if (url) {
          listened = true;
          this.failures = 0;
          this.failed(undefined);
          this.listener(url);
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.log.write(chunk.toString('utf8'));
      process.stderr.write(chunk);
    });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const controller of this.inspections.values()) controller.abort();
      this.inspections.clear();
      this.listener(undefined);
      if (this.stopping) return;
      if (!listened) this.failed(this.log.reason(code));
      const wait = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)] ?? 60_000;
      this.failures += 1;
      this.timer = setTimeout(() => void this.start(), wait);
    });
  }

  /** Starts it again now, as the owner asked, rather than when the next attempt is due. */
  retry(): void {
    if (this.child || this.stopping) return;
    clearTimeout(this.timer);
    this.failures = 0;
    void this.start();
  }

  /** Restarts the local gateway even when its process is alive but no longer answering. */
  async restart(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    clearTimeout(this.timer);
    try {
      const child = this.child;
      if (child) await this.stopChild(child);
      this.failures = 0;
      this.stopping = false;
      await this.start();
    } catch (error) {
      this.stopping = false;
      throw error;
    }
  }

  /** Lets the gateway finish what it is writing; it is killed if it has not ended in time. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    const child = this.child;
    if (!child) return;
    await this.stopChild(child);
  }

  private async stopChild(child: UtilityProcess): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let forced: NodeJS.Timeout | undefined;
      const forceStop = setTimeout(() => {
        try {
          child.kill();
        } catch (error) {
          reject(error);
          return;
        }
        forced = setTimeout(
          () => reject(new Error('The local gateway did not stop after being killed.')),
          2_000,
        );
      }, 5_000);
      child.once('exit', () => {
        clearTimeout(forceStop);
        if (forced) clearTimeout(forced);
        resolve();
      });
      child.postMessage({ stop: true });
    });
  }
}

/**
 * Something else took the port GitHub and MCP servers know the gateway by, so they would send
 * the owner back to the wrong place: the owner connects them again.
 */
function announceMove(): void {
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'Jian moved its local gateway',
    body: 'Another app took its address. Connect GitHub and MCP sign-ins again in Settings.',
  }).show();
}

/** The address in the gateway's one line of its own on stdout, among Fastify's log lines. */
function listening(line: string): string | undefined {
  try {
    const parsed = JSON.parse(line) as { listening?: unknown };
    return typeof parsed.listening === 'string' ? parsed.listening : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Packaged, the gateway is one bundled file with its two native dependencies in the app's
 * resources (scripts/stage-gateway.mjs). From
 * source, it is the repository's TypeScript, which tsx compiles as it loads (see the script).
 */
function launch(): { entry: string; cwd: string; execArgv: string[] } {
  if (app.isPackaged) {
    const root = join(process.resourcesPath, 'gateway');
    return { entry: join(root, 'dist', 'bundle', 'local.mjs'), cwd: root, execArgv: [] };
  }
  const root = join(import.meta.dirname, '../../../gateway');
  return { entry: join(root, 'scripts', 'local-from-source.mjs'), cwd: root, execArgv: [] };
}
