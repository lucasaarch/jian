import type { createJianApp } from './app.js';
import { error } from './logger.js';

const desktop = (
  process as NodeJS.Process & {
    parentPort?: {
      on(event: 'message', listener: (message: { data: unknown }) => void): void;
      off(event: 'message', listener: (message: { data: unknown }) => void): void;
      postMessage(message: unknown): void;
    };
  }
).parentPort;

// A stop can arrive while pg_ctl is still starting. Finish acquiring resources
// before disposing them, and never report readiness after a stop request.
let stopping = false;
let requestStop!: (signal: NodeJS.Signals) => void;
const stopped = new Promise<NodeJS.Signals>((resolve) => {
  requestStop = (signal) => {
    stopping = true;
    resolve(signal);
  };
});

function onMessage({ data }: { data: unknown }) {
  if (data === 'stop') requestStop('SIGTERM');
}
process.on('SIGINT', requestStop);
process.on('SIGTERM', requestStop);
desktop?.on('message', onMessage);

let app: ReturnType<typeof createJianApp> | undefined;
try {
  // Import the process configuration inside the startup boundary so Electron also
  // receives startup-error when environment validation fails.
  const { createJianApp: createApp } = await import('./app.js');
  app = createApp();
  const address = await app.start();
  if (desktop && !stopping) {
    desktop.postMessage({
      type: 'ready',
      address,
    });
  }
} catch (err) {
  error('Failed to start Jian Gateway', { err });
  process.exitCode = 1;
  requestStop('SIGTERM');
  desktop?.postMessage({ type: 'startup-error' });
}

const signal = await stopped;
try {
  await app?.stop(signal);
} catch (err) {
  error('Failed to shut down Jian Gateway', { signal, err });
  process.exitCode = 1;
}
if (desktop) {
  desktop.off('message', onMessage);
  // Electron's utility process can stay alive on IPC handles after cleanup.
  process.exit(process.exitCode ?? 0);
}
