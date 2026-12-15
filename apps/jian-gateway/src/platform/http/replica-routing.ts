import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RedisShards } from '../redis/shards.js';
import { errorResponseSchema } from './schemas/common.js';

declare module 'fastify' {
  interface FastifyRequest {
    replicaSignal?: AbortSignal;
  }
  interface FastifyContextConfig {
    // Some operations keep serving a result after closing the HTTP response.
    retainSlotMs?: number;
  }
}

const hop = 'x-jian-replica-hop';
const DRAIN_MS = 5_000;
const unavailable = { error: 'The gateway replica is unavailable.' };

// Stream in both directions so the owner enforces the original body limits,
// observes disconnects and can deliver SSE frames before a turn completes.
function forward(origin: string, request: FastifyRequest, reply: FastifyReply) {
  const path = request.raw.url;
  if (!path?.startsWith('/v1/') || request.headers[hop] !== undefined)
    return reply.code(503).send(unavailable);
  const headers: Record<string, string> = { [hop]: '1' };
  for (const name of [
    'authorization',
    'content-type',
    'content-length',
    'last-event-id',
    'accept',
  ]) {
    const value = request.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  const send = origin.startsWith('https:') ? httpsRequest : httpRequest;
  const upstream = send(origin, { method: request.method, path, headers });
  const output = reply.raw;
  reply.hijack();
  const abort = () => upstream.destroy();
  const fail = () => {
    abort();
    if (output.destroyed || output.writableEnded) return;
    if (output.headersSent) output.destroy();
    else {
      output.writeHead(503, { 'content-type': 'application/json', connection: 'close' });
      output.end(JSON.stringify(unavailable));
    }
  };
  output.once('close', abort);
  request.raw.once('aborted', abort);
  upstream.once('error', fail);
  upstream.setTimeout(135_000, fail);
  upstream.once('socket', (socket) => {
    if (!socket.connecting) return;
    const timeout = setTimeout(fail, 3000).unref();
    const done = () => clearTimeout(timeout);
    socket.once(origin.startsWith('https:') ? 'secureConnect' : 'connect', done);
    socket.once('close', done);
  });
  upstream.once('response', (response) => {
    response.once('error', fail);
    if (output.destroyed) {
      response.destroy();
      return;
    }
    for (const name of [
      'content-type',
      'cache-control',
      'x-accel-buffering',
      'content-disposition',
      'retry-after',
    ]) {
      const value = response.headers[name];
      if (value !== undefined) output.setHeader(name, value);
    }
    output.writeHead(response.statusCode ?? 503);
    response.pipe(output);
  });
  request.raw.pipe(upstream);
}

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
        return forward(destination.origin, request, reply);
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
