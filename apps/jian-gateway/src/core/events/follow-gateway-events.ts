import type { GatewayEvent, GatewayEventRepository } from './gateway-events.js';

const HEARTBEAT_MS = 15_000;
const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;

function parseCursor(header: string | undefined): string | null | undefined {
  if (header === undefined) return undefined;
  if (!/^\d{1,19}$/.test(header)) return null;
  const cursor = BigInt(header);
  return cursor <= MAX_POSTGRES_BIGINT ? cursor.toString() : null;
}

class EventWakeup {
  private pending = false;
  private resume: (() => void) | undefined;

  notify = () => {
    this.pending = true;
    this.resume?.();
  };

  async wait(signal: AbortSignal): Promise<boolean> {
    if (!this.pending && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          this.resume = undefined;
          resolve();
        };
        const timer = setTimeout(finish, HEARTBEAT_MS);
        timer.unref();
        this.resume = finish;
        signal.addEventListener('abort', finish, { once: true });
      });
    }

    const pending = this.pending;
    this.pending = false;
    return pending;
  }
}

export class FollowGatewayEvents {
  private readonly gatewayEventRepository: GatewayEventRepository;

  constructor({ gatewayEventRepository }: { gatewayEventRepository: GatewayEventRepository }) {
    this.gatewayEventRepository = gatewayEventRepository;
  }

  /** An empty item marks an idle interval. */
  async *execute(
    tenantId: string,
    lastEventId: string | undefined,
    signal: AbortSignal,
    includeMemories = false,
  ): AsyncGenerator<GatewayEvent | null> {
    if (signal.aborted) return;
    let cursor = parseCursor(lastEventId);
    let initializing = true;
    let replayThrough: string | undefined;
    const wakeup = new EventWakeup();
    const unsubscribe = this.gatewayEventRepository.subscribe(tenantId, wakeup.notify);
    signal.addEventListener('abort', unsubscribe, { once: true });

    try {
      while (!signal.aborted) {
        const { highWater, replayFloor, changes } = await this.gatewayEventRepository.read(
          tenantId,
          cursor ?? undefined,
          replayThrough,
        );
        if (signal.aborted) return;

        if (cursor === undefined) {
          cursor = highWater;
          initializing = false;
          yield { type: 'ready', cursor };
        } else if (
          cursor === null ||
          BigInt(cursor) < BigInt(replayFloor) ||
          BigInt(cursor) > BigInt(highWater)
        ) {
          cursor = highWater;
          initializing = false;
          replayThrough = undefined;
          yield { type: 'reset', cursor };
        } else {
          // Once a resume begins, only replay through its snapshot. Live writes cannot delay ready.
          if (initializing) replayThrough ??= highWater;
          for (const change of changes) {
            if (signal.aborted) return;
            cursor = change.cursor;
            // Older panels reject unfamiliar resources. Their replay cursor still advances.
            if (includeMemories || change.resource !== 'memories') yield change;
          }
          if (cursor !== (replayThrough ?? highWater)) continue;
          if (initializing) {
            initializing = false;
            replayThrough = undefined;
            yield { type: 'ready', cursor };
          }
        }

        while (!signal.aborted) {
          if (await wakeup.wait(signal)) break;
          if (!signal.aborted) yield null;
        }
      }
    } finally {
      signal.removeEventListener('abort', unsubscribe);
      unsubscribe();
    }
  }
}
