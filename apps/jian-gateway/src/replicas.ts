/**
 * Connects Gateway HTTP requests to tenant shard ownership. `app.ts` registers these
 * hooks after tenant authentication. A request either runs locally under a lease or
 * streams to its owner, where the original credential is verified again. The active
 * Gateway and the compatibility HTTP server share the forwarding function.
 *
 * The coordinator owns Redis state. This module owns the HTTP responses that have
 * passed admission, including those forwarded to another process. Startup advertises
 * the replica after HTTP opens its listening socket. Shutdown stops admission, waits for
 * existing responses, and leaves the cluster after HTTP closes.
 */
import { randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { type AddressInfo, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { JianGatewayConfig } from '#gateway/config.js';
import { createTenantShards } from '#gateway/replica-coordination.js';
import { errorResponseSchema, httpError } from '#gateway/routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    replicaSignal?: AbortSignal;
  }
}

const REPLICA_HOP_HEADER = 'x-jian-replica-hop';
const REPLICA_TARGET_HEADER = 'x-jian-replica-target';
const PEER_CHALLENGE_HEADER = 'x-jian-replica-challenge';
const PEER_PROOF_HEADER = 'x-jian-replica-proof';
const DRAIN_TIMEOUT_MS = 5_000;
const PEER_PROBE_TIMEOUT_MS = 1_000;
const PEER_CONNECT_TIMEOUT_MS = 3_000;
const PEER_IDLE_TIMEOUT_MS = 135_000;
const unavailable = httpError.replicaUnavailable;

const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'content-type',
  'content-length',
  'last-event-id',
  'accept',
];
const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'x-accel-buffering',
  'content-disposition',
  'retry-after',
];

// Cluster lifecycle and HTTP admission

/**
 * Register replica support after authentication. Route schemas document the same
 * responses in every mode. Redis connects only when the caller starts the returned
 * lifecycle, so OpenAPI export can load the schemas offline.
 */
export function registerReplicas(app: FastifyInstance, config: JianGatewayConfig) {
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

  // The drain wait runs before Fastify closes. Cancel any responses that outlast it.
  app.addHook('preClose', async () => {
    for (const output of activeResponses.keys()) output.destroy();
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

  return { start: shards.start, drain };
}

/**
 * Use the assigned port and addresses of this listener. A wildcard can cover both
 * a Docker bridge and a multi-host overlay. Advertise both so peers can find a route
 * through the network they share with this process.
 */
function listenerOrigins(listener: AddressInfo | string | null) {
  if (!listener || typeof listener === 'string') return [];

  const { address, port } = listener;
  const wildcard = address === '0.0.0.0' || address === '::';
  const addresses = wildcard
    ? Object.values(networkInterfaces())
        .flatMap((entries) => entries ?? [])
        .filter((entry) => !entry.internal && (address === '::' || entry.family === 'IPv4'))
        .filter((entry) => entry.family === 'IPv4' || entry.scopeid === 0)
        .map((entry) => entry.address)
    : [address];

  return [...new Set(addresses)].map((ip) => `http://${isIPv6(ip) ? `[${ip}]` : ip}:${port}`);
}

/**
 * An address may be unreachable from this peer or may now belong to another process.
 * A signed health challenge identifies the intended replica before sending any user
 * headers or body. Probes run in parallel so an unreachable bridge cannot delay an
 * answer from the overlay.
 */
async function resolvePeerOrigin(
  origins: readonly string[],
  expectedProof: (challenge: string) => string,
) {
  const challenge = randomBytes(16).toString('hex');
  const proof = expectedProof(challenge);
  const pending = new AbortController();
  const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(PEER_PROBE_TIMEOUT_MS)]);

  try {
    return await Promise.any(
      origins.map(async (origin) => {
        const response = await fetch(new URL('/health', origin), {
          method: 'HEAD',
          headers: { [PEER_CHALLENGE_HEADER]: challenge },
          redirect: 'error',
          signal,
        });
        if (!response.ok || response.headers.get(PEER_PROOF_HEADER) !== proof) {
          throw new Error('The advertised address did not identify the gateway replica.');
        }
        return origin;
      }),
    );
  } finally {
    pending.abort();
  }
}

// HTTP forwarding

/**
 * Stream an authenticated request to the verified peer origin before Fastify parses
 * the body. The destination still authenticates the request, enforces body limits, and
 * can stream SSE frames back as they arrive. A single hop prevents stale placements
 * from sending requests back and forth between replicas.
 *
 * After hijacking the reply, this function owns cancellation and errors. Return 503
 * if the peer fails before sending headers. Close a partial response after headers
 * have been sent, since repeating the request could repeat a write.
 */
export function forwardReplicaRequest(
  origin: string,
  request: FastifyRequest,
  reply: FastifyReply,
  replicaId?: string,
) {
  const path = request.raw.url;
  if (!path?.startsWith('/v1/') || request.headers[REPLICA_HOP_HEADER] !== undefined) {
    return reply.code(503).send(unavailable);
  }

  const headers: Record<string, string> = { [REPLICA_HOP_HEADER]: '1' };
  if (replicaId) headers[REPLICA_TARGET_HEADER] = replicaId;
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }

  const secure = origin.startsWith('https:');
  const send = secure ? httpsRequest : httpRequest;
  const upstream = send(origin, { method: request.method, path, headers });
  const output = reply.raw;
  reply.hijack();

  function abortUpstream() {
    upstream.destroy();
  }

  function handlePeerFailure() {
    abortUpstream();
    if (output.destroyed || output.writableEnded) return;

    if (output.headersSent) {
      output.destroy();
      return;
    }

    output.writeHead(503, { 'content-type': 'application/json', connection: 'close' });
    output.end(JSON.stringify(unavailable));
  }

  output.once('close', abortUpstream);
  request.raw.once('aborted', abortUpstream);
  upstream.once('error', handlePeerFailure);
  upstream.setTimeout(PEER_IDLE_TIMEOUT_MS, handlePeerFailure);

  upstream.once('socket', (socket) => {
    if (!socket.connecting) return;

    const connectionTimer = setTimeout(handlePeerFailure, PEER_CONNECT_TIMEOUT_MS).unref();
    const clearConnectionTimer = () => clearTimeout(connectionTimer);
    socket.once(secure ? 'secureConnect' : 'connect', clearConnectionTimer);
    socket.once('close', clearConnectionTimer);
  });

  upstream.once('response', (response) => {
    response.once('error', handlePeerFailure);
    pipePeerResponse(response, output);
  });
  request.raw.pipe(upstream);
}

function pipePeerResponse(response: IncomingMessage, output: FastifyReply['raw']) {
  if (output.destroyed) {
    response.destroy();
    return;
  }

  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers[name];
    if (value !== undefined) output.setHeader(name, value);
  }
  output.writeHead(response.statusCode ?? 503);
  response.pipe(output);
}
