/** HTTP delivery for the durable tenant event feed. */
import { once } from 'node:events';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Database } from '#gateway/database/default.js';
import { followGatewayEvents } from '#gateway/features/events/feed.js';
import { errorResponseSchema, httpError, type RouteHandler } from '#gateway/http/contracts.js';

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

export type EventFeedRuntime = {
  database: Database;
  shutdown: AbortController;
  activeResponses: Set<FastifyReply['raw']>;
  stop(): void;
};

declare module 'fastify' {
  interface FastifyInstance {
    eventFeed: EventFeedRuntime;
  }
}

const heartbeatMs = 15_000;

/** Attach per-app stream state and shutdown to the Fastify server before routes register. */
export function registerEventFeed(server: FastifyInstance, database: Database) {
  const eventFeed: EventFeedRuntime = {
    database,
    shutdown: new AbortController(),
    activeResponses: new Set(),
    stop() {
      eventFeed.shutdown.abort();
      // Hijacked responses own their sockets. Close them before Fastify drains the server.
      for (const response of eventFeed.activeResponses) response.destroy();
    },
  };
  server.decorate('eventFeed', eventFeed);
}

const eventHandler: RouteHandler<typeof eventSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  if (reply.raw.destroyed) return;
  const runtime = request.server.eventFeed;
  if (runtime.shutdown.signal.aborted) return reply.code(503).send(httpError.replicaUnavailable);

  const disconnected = new AbortController();
  const stop = () => disconnected.abort();
  const signal = AbortSignal.any([runtime.shutdown.signal, disconnected.signal]);
  const header = request.headers['last-event-id'];
  const cursor = typeof header === 'string' ? header : undefined;
  runtime.activeResponses.add(reply.raw);
  reply.raw.once('close', stop);
  request.raw.once('aborted', stop);
  try {
    for await (const event of followGatewayEvents(
      runtime.database,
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
    runtime.activeResponses.delete(reply.raw);
    reply.raw.removeListener('close', stop);
    request.raw.removeListener('aborted', stop);
    if (signal.aborted) reply.raw.destroy();
    else if (reply.raw.headersSent && !reply.raw.destroyed) reply.raw.end();
  }
};

export const eventEndpoint = { schema: eventSchema, handler: eventHandler };
