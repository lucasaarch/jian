/**
 * Connects Gateway HTTP requests to tenant shard ownership. `app.ts` registers these
 * hooks after tenant authentication. A request either runs locally under a lease or
 * streams to its owner, where the original credential is verified again. Request
 * forwarding and peer address discovery live in their own modules.
 *
 * The coordinator owns Redis state. This module owns the HTTP responses that have
 * passed admission, including those forwarded to another process. Startup advertises
 * the replica after HTTP opens its listening socket. Shutdown stops admission, waits for
 * existing responses, and leaves the cluster after HTTP closes.
 */
import { setTimeout as wait } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { config } from '#gateway/config.js';
import { errorResponseSchema, httpError } from '#gateway/http/contracts.js';
import {
  listenerOrigins,
  PEER_CHALLENGE_HEADER,
  PEER_PROOF_HEADER,
  resolvePeerOrigin,
} from './peer-discovery.js';
import { forwardReplicaRequest, REPLICA_TARGET_HEADER } from './request-forwarding.js';
import { createTenantShards } from './tenant-shards.js';

declare module 'fastify' {
  interface FastifyRequest {
    replicaSignal?: AbortSignal;
  }
}

const DRAIN_TIMEOUT_MS = 5_000;
const unavailable = httpError.replicaUnavailable;

// Cluster lifecycle and HTTP admission

/**
 * Register replica support after authentication. Route schemas document the same
 * responses in every mode. Redis connects only when the caller starts the returned
 * lifecycle, so OpenAPI export can load the schemas offline.
 */
export function registerReplicas(app: FastifyInstance) {
  app.addHook('onRoute', (route) => {
    if (route.url !== '/health' && !route.url.startsWith('/v1/')) return;

    route.schema ??= {};
    route.schema.response = Object.assign({}, route.schema.response, {
      503: errorResponseSchema,
    });
  });

  const { JIAN_REDIS_URL: redisUrl, JIAN_MASTER_KEY: masterKey } = config;
  if (!redisUrl || !masterKey) return;

  const shards = createTenantShards({
    redisUrl,
    getOrigins: () => listenerOrigins(app.server.address()),
    masterKey,
    namespace: `v3:${config.TENANCY_MODE}`,
    resolvePeerOrigin,
  });
  const activeResponses = new Map<FastifyReply['raw'], Promise<void>>();
  let draining = false;

  app.addHook('onRequest', async (request, reply) => {
    const { tenantId } = request;
    const isHealthCheck = request.routeOptions.url === '/health';
    if (!tenantId && !isHealthCheck) return;

    // /health includes cluster readiness so a load balancer can stop sending new work.
    if (draining || !shards.ready()) return reply.code(503).send(unavailable);
    if (isHealthCheck) {
      const challenge = request.headers[PEER_CHALLENGE_HEADER];
      if (typeof challenge === 'string' && /^[a-f0-9]{32}$/.test(challenge)) {
        reply.header(PEER_PROOF_HEADER, shards.peerProof(challenge));
      }
      return;
    }
    if (!tenantId) return;

    // The durable feed can replay from PostgreSQL on any ingress.
    if (request.routeOptions.config.useReplicaLease === false) return;

    const target = request.headers[REPLICA_TARGET_HEADER];
    if (target !== undefined && target !== shards.replicaId) {
      return reply.code(503).send(unavailable);
    }

    const output = reply.raw;
    const destination = await shards
      .route(tenantId, () => output.destroy())
      .catch(() => {
        request.log.warn('Gateway replica routing failed');
        return null;
      });

    // The client can disconnect, or shutdown can start, while the request awaits Redis.
    if (output.destroyed) {
      destination?.release?.();
      return;
    }
    if (!destination || draining) {
      destination?.release?.();
      return reply.code(503).send(unavailable);
    }

    trackResponse(output, destination.release);

    if (destination.release) {
      request.replicaSignal = destination.signal;
    } else {
      return forwardReplicaRequest(destination.origin, request, reply, destination.replicaId);
    }
  });

  // After the bounded drain, close sockets left by hijacked forwarding responses.
  // Fastify's ordinary idle-connection cleanup does not own those responses.
  app.addHook('preClose', async () => {
    for (const output of activeResponses.keys()) output.destroy();
    app.server.closeAllConnections();
  });
  app.addHook('onClose', shards.close);

  function trackResponse(output: FastifyReply['raw'], release?: () => void) {
    const closed = new Promise<void>((resolve) => {
      output.once('close', () => {
        activeResponses.delete(output);
        release?.();
        resolve();
      });
    });
    activeResponses.set(output, closed);
  }

  async function drain() {
    draining = true;
    await shards.drain(DRAIN_TIMEOUT_MS);
    if (!activeResponses.size) return;

    const timer = new AbortController();
    try {
      await Promise.race([
        Promise.all(activeResponses.values()),
        wait(DRAIN_TIMEOUT_MS, undefined, { signal: timer.signal, ref: false }),
      ]);
    } finally {
      timer.abort();
    }
  }

  return {
    start: shards.start,
    drain,
    admitWork: (tenantId: string) => (draining ? undefined : shards.admitWork(tenantId)),
  };
}
