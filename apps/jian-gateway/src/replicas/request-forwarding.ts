/**
 * Streams an admitted request to its verified shard owner. The peer reauthenticates
 * credentials and enforces the same body limits; this module owns stream cancellation,
 * the single-hop guard, and the response headers permitted back to the client.
 */
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { httpError } from '#gateway/http/contracts.js';

export const REPLICA_HOP_HEADER = 'x-jian-replica-hop';
export const REPLICA_TARGET_HEADER = 'x-jian-replica-target';

const PEER_CONNECT_TIMEOUT_MS = 3_000;
const PEER_IDLE_TIMEOUT_MS = 135_000;
const unavailable = httpError.replicaUnavailable;

const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'content-type',
  'content-length',
  'last-event-id',
  'x-jian-cloud-access',
  'accept',
];
const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'x-accel-buffering',
  'content-disposition',
  'retry-after',
];

/**
 * Stream an authenticated request to its verified peer origin before Fastify parses
 * the body. A single hop prevents stale placements from looping between replicas.
 * If a peer fails before headers, return 503; after headers, close the partial response
 * so a potentially repeated write is never replayed automatically.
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
