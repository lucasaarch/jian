import { once } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FollowGatewayEvents } from '#gateway/core/events/follow-gateway-events.js';

const MAX_BACKPRESSURE_MS = 15_000;

export async function sendGatewayEvents(
  request: FastifyRequest,
  reply: FastifyReply,
  followGatewayEvents: FollowGatewayEvents,
  tenantId: string,
  lastEventId: string | undefined,
  shutdown: AbortSignal,
  includeMemories: boolean,
): Promise<void> {
  if (reply.raw.destroyed) return;
  const abort = new AbortController();
  const stop = () => abort.abort();
  const signal = AbortSignal.any([abort.signal, shutdown]);
  reply.raw.once('close', stop);
  request.raw.once('aborted', stop);

  try {
    for await (const event of followGatewayEvents.execute(
      tenantId,
      lastEventId,
      signal,
      includeMemories,
    )) {
      if (signal.aborted) return;
      if (!reply.raw.headersSent) {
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
        const drainSignal = AbortSignal.any([signal, AbortSignal.timeout(MAX_BACKPRESSURE_MS)]);
        await once(reply.raw, 'drain', { signal: drainSignal });
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    if (!reply.raw.headersSent) throw err;
    request.log.warn({ err }, 'Gateway event stream closed');
    reply.raw.destroy();
  } finally {
    reply.raw.removeListener('close', stop);
    request.raw.removeListener('aborted', stop);
    if (!reply.raw.destroyed) {
      if (signal.aborted) reply.raw.destroy();
      else if (reply.raw.headersSent) reply.raw.end();
    }
  }
}
