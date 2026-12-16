/**
 * Publishes changes from Agents, Providers and Defaults to the Desktop over SSE.
 * A mutation writes its event in the same PostgreSQL transaction. The Desktop
 * reconnects with its last event ID and any replica can replay from that point.
 * When the cursor has fallen outside the replay window, `reset` tells the Desktop
 * to refresh its cached data and resume from the latest cursor.
 *
 * LISTEN/NOTIFY wakes readers. The event log in PostgreSQL determines what to send,
 * so missed notifications and changing replicas do not lose committed changes.
 */
import { once } from 'node:events';
import { and, eq, lte, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { type Database, gatewayEventChannel, type JianTransaction } from '#gateway/database.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/routes.js';
import { gatewayChangeEvents, gatewayEventCursors } from '#gateway/schema.js';

const retainedChanges = 1024n;
const replayPageSize = 64;
const heartbeatMs = 15_000;
const maxCursor = 9_223_372_036_854_775_807n;

type CatalogChange = Pick<typeof gatewayChangeEvents.$inferInsert, 'resource' | 'action' | 'id'>;
type ReplayRow = CatalogChange & {
  high_water: string;
  replay_floor: string;
  cursor: string | null;
};
type FeedEvent =
  | { type: 'ready' | 'reset'; cursor: string }
  | ({ type: 'change'; cursor: string } & Omit<CatalogChange, 'id'> & { id?: string });

// Recording committed changes

/**
 * Use the caller's mutation transaction. The cursor row stays locked through commit.
 * If a second writer could publish cursor 12 before cursor 11 committed, a reader
 * that advanced to 12 would never receive 11. PostgreSQL also defers the wake-up
 * notification until the transaction commits.
 */
export async function recordGatewayChange(
  tx: JianTransaction,
  tenantId: string,
  change: CatalogChange,
) {
  const [next] = await tx
    .insert(gatewayEventCursors)
    .values({ tenantId, cursor: 1n })
    .onConflictDoUpdate({
      target: gatewayEventCursors.tenantId,
      set: { cursor: sql`${gatewayEventCursors.cursor} + 1` },
    })
    .returning({ cursor: gatewayEventCursors.cursor });
  if (!next) throw new Error('The Gateway event cursor was not returned.');

  await tx.insert(gatewayChangeEvents).values({ ...change, tenantId, cursor: next.cursor });
  if (next.cursor > retainedChanges) {
    await tx
      .delete(gatewayChangeEvents)
      .where(
        and(
          eq(gatewayChangeEvents.tenantId, tenantId),
          lte(gatewayChangeEvents.cursor, next.cursor - retainedChanges),
        ),
      );
  }
  await tx.execute(sql`SELECT pg_notify(${gatewayEventChannel}, ${tenantId})`);
}

// Public feed contract

/** The generated Desktop client uses this schema for both active and legacy Gateway feeds. */
export const gatewayEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), cursor: z.string().regex(/^(0|[1-9][0-9]*)$/) }),
  z.object({ type: z.literal('reset'), cursor: z.string().regex(/^(0|[1-9][0-9]*)$/) }),
  z.object({
    type: z.literal('change'),
    cursor: z.string().regex(/^(0|[1-9][0-9]*)$/),
    resource: z.enum(['agents', 'providers', 'conversations', 'usage', 'memories', 'defaults']),
    action: z.enum(['created', 'updated', 'deleted']),
    id: z.uuid().optional(),
    agentId: z.uuid().optional(),
    notice: z.enum(['completed', 'waiting', 'failed']).optional(),
  }),
]);

const eventSchema = {
  operationId: 'followGatewayEvents',
  summary: 'Follow changes for the authenticated tenant',
  querystring: z.object({
    includeMemories: z.literal('true').optional(),
    includeDefaults: z.literal('true').optional(),
  }),
  headers: z.looseObject({
    'last-event-id': z
      .string()
      .optional()
      .describe('The decimal cursor from the last processed event.'),
  }),
  response: { 200: z.string(), 401: errorResponseSchema, 503: errorResponseSchema },
};

// Replay and live delivery

/** Undefined starts at the live edge. Null marks an invalid cursor and requires a reset. */
function decodeCursor(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d{1,19}$/.test(value) || BigInt(value) > maxCursor) return null;
  return BigInt(value).toString();
}

/**
 * Read the bounds and the replay page in one snapshot so pruning cannot remove
 * rows between validating a cursor and fetching its changes. The floor is one
 * before the first retained event, since the cursor itself has already been seen.
 */
async function readReplayPage(
  database: Database,
  tenantId: string,
  after?: string,
  through?: string,
) {
  const { rows } = await database.db.execute<ReplayRow>(sql`
    WITH bounds AS (
      SELECT coalesce((SELECT cursor FROM ${gatewayEventCursors}
        WHERE tenant_id = ${tenantId}), 0) AS high_water,
        (SELECT cursor - 1 FROM ${gatewayChangeEvents}
          WHERE tenant_id = ${tenantId} ORDER BY cursor LIMIT 1) AS replay_floor
    )
    SELECT bounds.high_water::text, coalesce(bounds.replay_floor, bounds.high_water)::text
      AS replay_floor, page.cursor::text, page.resource, page.action, page.resource_id AS id
    FROM bounds
    LEFT JOIN LATERAL (
      SELECT cursor, resource, action, resource_id
      FROM ${gatewayChangeEvents}
      WHERE tenant_id = ${tenantId}
        AND ${after ?? null}::bigint BETWEEN coalesce(bounds.replay_floor, bounds.high_water) AND bounds.high_water
        AND cursor > ${after ?? null}::bigint
        AND cursor <= coalesce(${through ?? null}::bigint, bounds.high_water)
      ORDER BY cursor LIMIT ${replayPageSize}
    ) page ON true
    ORDER BY page.cursor
  `);
  const bounds = rows[0];
  if (!bounds) throw new Error('The Gateway event bounds were not returned.');

  return {
    highWater: bounds.high_water,
    replayFloor: bounds.replay_floor,
    changes: rows.filter((row): row is ReplayRow & { cursor: string } => row.cursor !== null),
  };
}

/** Latch notifications received while the stream is reading a page or writing to the client. */
function createWakeup() {
  let pending = false;
  let wake: (() => void) | undefined;
  return {
    notify() {
      pending = true;
      wake?.();
    },
    async wait(signal: AbortSignal) {
      if (!pending && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            wake = undefined;
            resolve();
          };
          const timer = setTimeout(finish, heartbeatMs).unref();
          wake = finish;
          signal.addEventListener('abort', finish, { once: true });
        });
      }
      const signaled = pending;
      pending = false;
      return signaled;
    },
  };
}

async function* followChanges(
  database: Database,
  tenantId: string,
  lastEventId: string | undefined,
  signal: AbortSignal,
  includeDefaults: boolean,
): AsyncGenerator<FeedEvent | null> {
  let cursor = decodeCursor(lastEventId);
  let ready = false;
  let replayThrough: string | undefined;
  const wakeup = createWakeup();
  const unsubscribe = database.subscribeGatewayEvents(tenantId, wakeup.notify);

  try {
    while (!signal.aborted) {
      const { highWater, replayFloor, changes } = await readReplayPage(
        database,
        tenantId,
        cursor ?? undefined,
        replayThrough,
      );
      if (signal.aborted) return;

      if (cursor === undefined) {
        cursor = highWater;
        ready = true;
        yield { type: 'ready', cursor };
      } else if (
        cursor === null ||
        BigInt(cursor) < BigInt(replayFloor) ||
        BigInt(cursor) > BigInt(highWater)
      ) {
        cursor = highWater;
        ready = true;
        replayThrough = undefined;
        yield { type: 'reset', cursor };
      } else {
        // Pin the initial replay target so continuous writes cannot postpone `ready` indefinitely.
        if (!ready) replayThrough ??= highWater;
        for (const change of changes) {
          if (signal.aborted) return;
          // Older clients skip Defaults frames, but the stream still advances over those events.
          cursor = change.cursor;
          if (change.resource === 'defaults' && !includeDefaults) continue;
          yield {
            type: 'change',
            cursor,
            resource: change.resource,
            action: change.action,
            ...(change.id ? { id: change.id } : {}),
          };
        }
        if (cursor !== (replayThrough ?? highWater)) continue;
        if (!ready) {
          ready = true;
          replayThrough = undefined;
          yield { type: 'ready', cursor };
          continue;
        }
      }

      // Recheck on heartbeat too, covering a missed notification.
      const notified = await wakeup.wait(signal);
      if (!notified && !signal.aborted) yield null;
    }
  } finally {
    unsubscribe();
  }
}

// HTTP delivery and shutdown

/** Owns the SSE responses so Gateway shutdown can disconnect clients before draining Fastify. */
export function createEventEndpoint(database: Database) {
  const shutdown = new AbortController();
  const activeResponses = new Set<FastifyReply['raw']>();
  const handler: RouteHandler<typeof eventSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    if (reply.raw.destroyed) return;
    if (shutdown.signal.aborted) return reply.code(503).send(httpError.replicaUnavailable);

    const disconnected = new AbortController();
    const stop = () => disconnected.abort();
    const signal = AbortSignal.any([shutdown.signal, disconnected.signal]);
    const header = request.headers['last-event-id'];
    const cursor = typeof header === 'string' ? header : undefined;
    activeResponses.add(reply.raw);
    reply.raw.once('close', stop);
    request.raw.once('aborted', stop);
    try {
      for await (const event of followChanges(
        database,
        request.tenantId,
        cursor,
        signal,
        request.query.includeDefaults === 'true',
      )) {
        if (signal.aborted) return;
        if (!reply.raw.headersSent) {
          // Let Fastify handle errors until the first database read succeeds.
          reply.hijack();
          reply.raw.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            'x-accel-buffering': 'no',
          });
        }
        const frame = event
          ? `id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`
          : ': heartbeat\n\n';
        if (!reply.raw.write(frame)) {
          // Bound how long a slow client can keep a response waiting for the socket.
          const backpressure = AbortSignal.any([signal, AbortSignal.timeout(heartbeatMs)]);
          await once(reply.raw, 'drain', { signal: backpressure });
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!reply.raw.headersSent) throw error;
      request.log.warn('Gateway event stream closed');
      reply.raw.destroy();
    } finally {
      activeResponses.delete(reply.raw);
      reply.raw.removeListener('close', stop);
      request.raw.removeListener('aborted', stop);
      if (signal.aborted) reply.raw.destroy();
      else if (reply.raw.headersSent && !reply.raw.destroyed) reply.raw.end();
    }
  };

  return {
    endpoint: { schema: eventSchema, handler },
    stop() {
      shutdown.abort();
      // Hijacked responses own their sockets. Close them before Fastify drains the server.
      for (const response of activeResponses) response.destroy();
    },
  };
}
