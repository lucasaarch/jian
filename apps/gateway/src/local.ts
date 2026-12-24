import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createGateway } from './gateway.js';
import { LocalExecutor, runConcurrencySchema } from './runs/executors.js';
import { SecretBox } from './security/crypto.js';
import { setLocalMachineId } from './sessions/local-machine.js';
import { startupFailure } from './startup.js';
import { PGliteStore } from './storage/pglite.js';
import { nativeBrowser } from './web/native.js';

/**
 * The gateway a desktop app runs for its owner, on their own computer: its database is a
 * directory, its runs execute in this process, and it listens on loopback. WhatsApp connects
 * out from here and Telegram receives through the owner's public webhook address. The app
 * reads one line on stdout, `{"listening":"http://127.0.0.1:<port>"}`.
 */
/** The channel to the Electron app that started this process; absent anywhere else. */
type ParentPort = {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: { data: unknown }) => void): void;
};

const config = z
  .object({
    /**
     * Jian's own folder for this gateway: its database, its SSH keys, and the workspaces of earlier
     * versions. Its being set is what tells the gateway it runs on the owner's computer.
     */
    JIAN_LOCAL_DIR: z.string().min(1),
    /**
     * The app's whole data directory, which the file tools refuse. Required: without it a gateway
     * would run on the owner's home with its credentials in reach of them.
     */
    JIAN_APP_DATA: z.string().min(1),
    JIAN_API_TOKEN: z.string().min(32),
    /** One 32-byte key, base64: the app keeps it in the system's keychain. */
    JIAN_MASTER_KEY: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
    /** Historical id used to normalize sessions created before local execution was fixed. */
    JIAN_LOCAL_MACHINE_ID: z.uuid().optional(),
    /** 0 lets the system choose a free port, which the line on stdout names. */
    PORT: z.coerce.number().int().min(0).max(65535).default(0),
    JIAN_ALLOW_PRIVATE_ORIGINS: z.string().default(''),
    /**
     * The loopback address the app keeps for this gateway, port included. GitHub and MCP sign-ins
     * send the owner's browser back to it, so it has to stay the same from launch to launch.
     */
    JIAN_PUBLIC_URL: z.url().optional(),
    /** Runs at once, as on a server; the app passes its own environment through. */
    JIAN_RUN_CONCURRENCY: runConcurrencySchema,
  })
  .safeParse(process.env);

if (!config.success) {
  console.error(
    'The local gateway configuration is incomplete:',
    config.error.issues.map((issue) => issue.path.join('.')).join(', '),
  );
  process.exit(1);
}

const dir = config.data.JIAN_LOCAL_DIR;
setLocalMachineId(config.data.JIAN_LOCAL_MACHINE_ID);
await mkdir(join(dir, 'database'), { recursive: true });

const parentPort = (process as { parentPort?: ParentPort }).parentPort;
const gateway = await createGateway({
  ...(parentPort ? { nativeBrowser: nativeBrowser(parentPort) } : {}),
  store: await PGliteStore.open(join(dir, 'database')),
  box: new SecretBox({
    activeKeyId: 'local',
    keys: { local: Buffer.from(config.data.JIAN_MASTER_KEY, 'base64') },
  }),
  token: config.data.JIAN_API_TOKEN,
  role: 'all',
  executor: new LocalExecutor(config.data.JIAN_RUN_CONCURRENCY),
  channels: 'messaging',
  mode: 'local',
  // The owner's own model servers and MCP servers on this computer, over plain HTTP too.
  allowLoopback: true,
  allowPrivateOrigins: config.data.JIAN_ALLOW_PRIVATE_ORIGINS.split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  trustedProxies: [],
  ...(config.data.JIAN_PUBLIC_URL ? { publicUrl: config.data.JIAN_PUBLIC_URL } : {}),
  // Schedules read their hours in the owner's own zone, which is this computer's.
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

const stop = () => void gateway.stop().finally(() => process.exit(0));
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
// Run by the desktop app as an Electron utility process, it is asked to stop by a message:
// Windows has no SIGTERM, and a hard kill could cut the database mid-write.
parentPort?.on('message', ({ data }) => {
  const message = data as { stop?: unknown; type?: unknown; machineId?: unknown } | null;
  if (message?.stop === true) stop();
  if (message?.type === 'local-machine-id') {
    setLocalMachineId(typeof message.machineId === 'string' ? message.machineId : undefined);
  }
});

try {
  const { url } = await gateway.start({ host: '127.0.0.1', port: config.data.PORT });
  process.stdout.write(`${JSON.stringify({ listening: url })}\n`);
} catch (error) {
  console.error(startupFailure(gateway.stage(), error));
  await gateway.stop().catch(() => {});
  process.exit(1);
}
