import { setTimeout as wait } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { RedisShards } from '#gateway/platform/redis/shards.js';
import { forwardReplicaRequest } from '#gateway/replicas.js';
import { httpError } from '#gateway/routes.js';
import { errorResponseSchema } from './schemas/common.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    // Some operations keep serving a result after closing the HTTP response.
    retainSlotMs?: number;
  }
}

const DRAIN_MS = 5_000;
const unavailable = httpError.replicaUnavailable;

export function registerReplicaRouting(app: FastifyInstance, shards?: RedisShards) {
  app.addHook('onRoute', (route) => {
    if (
      !route.schema?.response ||
      route.config?.tenantProvisioning ||
      route.url.startsWith('/v1/local/')
    )
      return;
    if (route.url.startsWith('/v1/') || route.url === '/health')
      Object.assign(route.schema.response, { 503: errorResponseSchema });
  });
  if (!shards) return;
  let draining = false;
  const turns = new Set<Promise<void>>();
  const forwarded = new Set<FastifyReply['raw']>();
  app.addHook('preClose', async () => {
    for (const response of forwarded) response.destroy();
  });
  app.addHook('onReady', async () => shards.start());
  app.addHook('onClose', async () => shards.close());
  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url;
    if (route === '/health' && (draining || !shards.ready))
      return reply.code(503).send(unavailable);
    // Machine-local APIs keep their original socket and loopback check.
    if (!request.tenantId || !route || route.startsWith('/v1/local/')) return;
    if (route.startsWith('/v1/llm/') && route.endsWith('/stream')) {
      if (draining) return reply.code(503).send(unavailable);
      if (reply.raw.destroyed) return;
      const turn = new Promise<void>((resolve) => reply.raw.once('close', resolve));
      turns.add(turn);
      void turn.then(() => turns.delete(turn));
    }
    try {
      const destination = await shards.route(request.tenantId, () => reply.raw.destroy());
      if (destination.release) {
        request.replicaSignal = destination.signal;
        const release = () =>
          destination.release(
            reply.raw.statusCode === 200 ? request.routeOptions.config.retainSlotMs : 0,
          );
        if (reply.raw.destroyed) release();
        else reply.raw.once('close', release);
        return;
      }
      if (!reply.raw.destroyed) {
        forwarded.add(reply.raw);
        reply.raw.once('close', () => forwarded.delete(reply.raw));
        return forwardReplicaRequest(destination.origin, request, reply);
      }
    } catch {
      request.log.warn('Gateway replica routing failed');
      return reply.code(503).send(unavailable);
    }
  });
  // Delay Fastify's preClose cancellation for both local and forwarded turns.
  // Long-lived event subscriptions must never block a rollout.
  return async () => {
    draining = true;
    if (!turns.size) return;
    await Promise.all([
      shards.drain(DRAIN_MS),
      Promise.race([Promise.all(turns), wait(DRAIN_MS, undefined, { ref: false })]),
    ]);
  };
}
