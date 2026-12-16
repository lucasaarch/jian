/**
 * Coordinates Redis membership and tenant shard routing for one Gateway process. The
 * active Gateway and compatibility adapter both call `route` to admit work. Each
 * installation's master key and protocol namespace define which replicas can share
 * ownership and which advertised origins can receive its requests.
 *
 * Redis assigns each shard to a single member. An ingress can remember a peer briefly,
 * but the peer checks its own lease before admitting work. Local cancellation and
 * retained affinity live in `local-leases.ts`; signed member records live in
 * `peer-identity.ts`.
 */
import { createClient } from '@redis/client';
import * as log from '#gateway/logger.js';
import { createLocalShardLeases, LEASE_SAFETY_MARGIN_MS, LEASE_TTL_MS } from './local-leases.js';
import { createReplicaIdentity } from './peer-identity.js';
import { drainMember, leaveCluster, locateSlot, renewSlots, tenantSlot } from './redis-leases.js';

const HEARTBEAT_INTERVAL_MS = 1_500;
const FORWARDING_HINT_TTL_MS = 500;

type ForwardingHint = {
  member: string;
  replicaId: string;
  origin: string;
  expiresAt: number;
};

type ShardRoute =
  | { replicaId: string; origin: string; signal?: never; release?: never }
  | { replicaId?: never; origin?: never; signal: AbortSignal; release(keepAliveMs?: number): void };

/**
 * Build a coordinator without connecting to Redis. Start it when the advertised origin
 * can receive requests. Replicas of the same installation use the same master key and
 * namespace. The compatibility adapter can retain a local tenant's shard between
 * requests so that background work remains reachable.
 */
export function createTenantShards({
  redisUrl,
  origin,
  getOrigins,
  masterKey,
  namespace,
  retainTenant,
  resolvePeerOrigin,
}: {
  redisUrl: string;
  origin?: string;
  getOrigins?: () => string[];
  masterKey: string;
  namespace: string;
  retainTenant?: string;
  resolvePeerOrigin?: (
    origins: readonly string[],
    expectedProof: (challenge: string) => string,
  ) => Promise<string>;
}) {
  const identity = createReplicaIdentity(masterKey, namespace);
  const { replicaId, membersKey } = identity;

  // Redis scripts touch member and shard keys atomically. Keep their hash tag identical.
  const drainingKey = `${membersKey}:draining`;

  const forwardingHints = new Map<string, ForwardingHint>();
  let localMember: string;
  let heartbeat: NodeJS.Timeout | undefined;
  let running = false;

  const commands = createClient({
    url: redisUrl,
    disableOfflineQueue: true,
    commandOptions: { timeout: 1200, rejectInFlight: true },
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: (attempt) => (running ? Math.min(200 * (attempt + 1), 3000) : false),
    },
  });
  const subscriber = commands.duplicate();

  for (const client of [commands, subscriber]) {
    client.on('error', () => log.warn('Gateway replica Redis connection failed'));
  }

  const localLeases = createLocalShardLeases({
    retainTenant,
    renewRedisLeases: async (shardKeys) =>
      (await commands.eval(renewSlots, {
        keys: [membersKey, ...shardKeys],
        arguments: [localMember, String(LEASE_TTL_MS)],
      })) as number[],
    onLeaseExpired: (activeRequests) => {
      if (running) log.warn('Gateway slot lease lost', { activeRequests });
    },
  });

  // Member identity and lifecycle

  function ready() {
    return running && commands.isReady && localLeases.ready();
  }

  async function start() {
    const configuredOrigins = getOrigins?.() ?? (origin ? [origin] : []);
    const origins = configuredOrigins.map((address) => new URL(address).origin);
    if (!origins.length)
      throw new Error('No HTTP listen address is available for gateway replicas.');

    localMember = identity.createMember(origins);

    try {
      await Promise.all([commands.connect(), subscriber.connect()]);
      await subscriber.subscribe(membersKey, invalidatePeer);
      await localLeases.renew();

      running = true;
      heartbeat = setInterval(
        () => void localLeases.renew().catch(() => log.warn('Gateway slot renewal failed')),
        HEARTBEAT_INTERVAL_MS,
      );
      heartbeat.unref();
      log.info('Gateway tenant sharding enabled');
    } catch {
      await close();
      throw new Error('Could not join the gateway replica group.');
    }
  }

  /** Exclude this member from new assignments while giving existing leases time to drain. */
  async function drain(durationMs: number) {
    if (!running) return;

    await commands
      .eval(drainMember, {
        keys: [membersKey, drainingKey],
        arguments: [localMember, String(durationMs + LEASE_TTL_MS)],
      })
      .catch(() => log.warn('Could not announce replica shutdown'));
  }

  async function close() {
    const wasRegistered = running;
    running = false;
    clearInterval(heartbeat);

    localLeases.expireAll();
    forwardingHints.clear();

    if (wasRegistered) {
      await commands
        .eval(leaveCluster, {
          keys: [membersKey, drainingKey],
          arguments: [localMember],
        })
        .catch(() => log.warn('Gateway replica registration will expire'));
    }

    if (subscriber.isOpen) subscriber.destroy();
    if (commands.isOpen) commands.destroy();
  }

  // Request admission

  /**
   * Choose where a tenant request should run. The caller forwards to `origin` when a
   * peer owns the shard. Local admission returns a signal that aborts on lease loss.
   * The caller releases its admission when the request ends, including on disconnect.
   */
  async function route(tenantId: string, cancelRequest: () => void): Promise<ShardRoute> {
    if (!ready()) throw new Error('Gateway replica unavailable.');

    const shardKey = keyForTenant(tenantId);
    const now = performance.now();
    const cached = forwardingHints.get(shardKey);
    if (cached && cached.expiresAt > now) {
      return { origin: cached.origin, replicaId: cached.replicaId };
    }

    const [member, ttlMs] = await locate(shardKey);
    if (member === localMember) {
      forwardingHints.delete(shardKey);
      return localLeases.admit(shardKey, tenantId, cancelRequest);
    }

    const peer = identity.verifyPeer(member);
    const peerOrigin = resolvePeerOrigin
      ? await resolvePeerOrigin([peer.primary, ...peer.alternates], (challenge) =>
          identity.peerProof(challenge, peer.replicaId),
        )
      : peer.primary;
    if (!ready()) throw new Error('Gateway replica unavailable.');

    const hintDurationMs = Math.min(ttlMs - LEASE_SAFETY_MARGIN_MS, FORWARDING_HINT_TTL_MS);
    forwardingHints.set(shardKey, {
      member,
      origin: peerOrigin,
      replicaId: peer.replicaId,
      expiresAt: now + hintDurationMs,
    });
    return { origin: peerOrigin, replicaId: peer.replicaId };
  }

  /** Retain shard affinity for a durable worker even when nobody is following its stream. */
  async function admitWork(tenantId: string) {
    const shardKey = keyForTenant(tenantId);
    const [member] = await locate(shardKey);
    if (member !== localMember) return undefined;

    return localLeases.admit(shardKey, tenantId, () => {});
  }

  async function locate(shardKey: string) {
    if (!ready()) throw new Error('Gateway replica unavailable.');

    const placement = (await commands.eval(locateSlot, {
      keys: [membersKey, shardKey, drainingKey],
      arguments: [localMember, String(LEASE_TTL_MS)],
    })) as [member: string, ttlMs: number] | null;
    if (!placement || !ready()) throw new Error('No active gateway replica.');
    return placement;
  }

  /**
   * Check live ownership for a state change that depends on it, such as taking over an
   * unfinished run under the PostgreSQL session lock. A cached destination is insufficient.
   */
  async function owns(tenantId: string) {
    const shardKey = keyForTenant(tenantId);
    const signal = localLeases.signalFor(shardKey);
    if (!ready() || !signal) return false;

    const owner = await commands.get(shardKey);
    return ready() && owner === localMember && !signal.aborted;
  }

  function keyForTenant(tenantId: string) {
    return `${membersKey}:slot:${tenantSlot(tenantId)}`;
  }

  /** Pub/Sub clears hints on graceful departure. Their short TTL handles missed notifications. */
  function invalidatePeer(member: string) {
    for (const [shardKey, hint] of forwardingHints) {
      if (hint.member === member) forwardingHints.delete(shardKey);
    }
  }

  return {
    replicaId,
    peerProof: identity.peerProof,
    ready,
    start,
    route,
    admitWork,
    owns,
    drain,
    close,
  };
}
