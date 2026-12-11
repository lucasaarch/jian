import type { GatewayEvent } from '@jian/protocol';
import { GatewayHttpError } from '../../api/errors';
import { streamGatewayEvents } from '../../api/gateway-events';
import type { GatewaySyncState } from '../../stores/gatewaysStore';

const MAX_RETRY_MS = 30_000;
const IDLE_TIMEOUT_MS = 45_000;

interface GatewayFeed {
  id: string;
  signal: AbortSignal;
  setStatus: (status: GatewaySyncState) => void;
  onEvent: (event: GatewayEvent, live: boolean) => void | Promise<void>;
}

export async function followGateway({
  id,
  signal,
  setStatus,
  onEvent,
}: GatewayFeed): Promise<void> {
  let cursor: string | undefined;
  let failures = 0;

  while (!signal.aborted) {
    const idle = new AbortController();
    let live = false;
    const requestSignal = AbortSignal.any([signal, idle.signal]);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const receivedActivity = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
    };

    receivedActivity();
    try {
      for await (const event of streamGatewayEvents(id, cursor, requestSignal, receivedActivity)) {
        if (signal.aborted) return;
        if (event.type === 'change' && cursor !== undefined && !isAfter(event.cursor, cursor))
          continue;
        await onEvent(event, live);
        // The gateway signals ready after replay. Replayed transitions must not alert again.
        if (event.type !== 'change') live = true;
        cursor = event.cursor;
        failures = 0;
        setStatus('connected');
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof GatewayHttpError && (error.status === 401 || error.status === 403)) {
        setStatus('unauthorized');
        return;
      }
      if (error instanceof GatewayHttpError && error.status === 404) {
        setStatus('unsupported');
        return;
      }
    } finally {
      clearTimeout(deadline);
      idle.abort();
    }

    if (signal.aborted) return;
    setStatus('offline');
    const delay = Math.min(MAX_RETRY_MS, 1_000 * 2 ** Math.min(failures++, 5));
    await wait(delay * (0.75 + Math.random() * 0.25), signal);
  }
}

// Decimal cursors can exceed Number.MAX_SAFE_INTEGER.
function isAfter(cursor: string, previous: string) {
  return (
    cursor.length > previous.length || (cursor.length === previous.length && cursor > previous)
  );
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}
