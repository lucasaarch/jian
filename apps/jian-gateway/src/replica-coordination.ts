/**
 * Owns Redis membership and tenant shard leases for one Gateway process. The active
 * Gateway and the compatibility adapter both call `route` to admit work. Each
 * installation's master key and protocol namespace define which replicas can share
 * ownership and which advertised origins can receive its requests.
 *
 * Redis assigns each shard to a single member. An ingress can remember a peer briefly,
 * but the peer checks its own lease before admitting work. Local leases track only the
 * requests and retained work that this process must cancel if Redis ownership is lost.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createClient } from '@redis/client';
import * as log from '#gateway/logger.js';
import {
  drainMember,
  leaveCluster,
  locateSlot,
  renewSlots,
  tenantSlot,
} from '#gateway/replica-leases.js';

const LEASE_TTL_MS = 6_000;
const HEARTBEAT_INTERVAL_MS = 1_500;
const LEASE_SAFETY_MARGIN_MS = 1_500;
const FORWARDING_HINT_TTL_MS = 500;

type LocalLease = {
  lifetime: AbortController;
  cancelRequests: Set<() => void>;
  retainUntil: number;
  expiryTimer?: NodeJS.Timeout;
};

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
  const replicaId = randomUUID();
  const signingKey = createHmac('sha256', Buffer.from(masterKey, 'base64'))
    .update(`jian:replicas:${namespace}`)
    .digest();

  // Redis scripts touch member and shard keys atomically. Keep their hash tag identical.
  const membersKey = `jian:{${sign('namespace').slice(0, 24)}}:replicas`;
  const drainingKey = `${membersKey}:draining`;

  const localLeases = new Map<string, LocalLease>();
  const forwardingHints = new Map<string, ForwardingHint>();
  let localMember: string;
  let heartbeat: NodeJS.Timeout | undefined;
  let running = false;
  let ownershipDeadline = 0;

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

  // Member identity and lifecycle

  function sign(value: string) {
    return createHmac('sha256', signingKey).update(value).digest('hex');
  }

  /** Trust a Redis destination only after verifying the signature over its ID and addresses. */
  function verifyPeer(member: string) {
    const [signature, replicaId, addresses, ...extra] = member.split('|');
    if (
      !signature ||
      !replicaId ||
      !addresses ||
      extra.length ||
      !/^[a-f0-9]{64}$/.test(signature)
    ) {
      throw new Error('Invalid gateway replica.');
    }

    const expected = sign(`${replicaId}|${addresses}`);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      throw new Error('Invalid gateway replica.');
    }

    const [primary, ...alternates] = addresses.split(',');
    if (!primary) throw new Error('Gateway replica has no advertised address.');

    return { replicaId, primary, alternates };
  }

  /** Prove which replica is answering at an address before forwarding a bearer token. */
  function peerProof(challenge: string, peerId: string = replicaId) {
    return sign(`peer-proof:${peerId}:${challenge}`);
  }

  function ready() {
    return running && commands.isReady && performance.now() < ownershipDeadline;
  }

  async function start() {
    const configuredOrigins = getOrigins?.() ?? (origin ? [origin] : []);
    const origins = configuredOrigins.map((address) => new URL(address).origin);
    if (!origins.length)
      throw new Error('No HTTP listen address is available for gateway replicas.');

    const advertisedAddress = `${replicaId}|${origins.join(',')}`;
    localMember = `${sign(advertisedAddress)}|${advertisedAddress}`;

    try {
      await Promise.all([commands.connect(), subscriber.connect()]);
      await subscriber.subscribe(membersKey, invalidatePeer);
      await renewLeases();

      running = true;
      heartbeat = setInterval(
        () => void renewLeases().catch(() => log.warn('Gateway slot renewal failed')),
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

    for (const [shardKey, lease] of localLeases) expireLease(shardKey, lease);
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

    const placement = (await commands.eval(locateSlot, {
      keys: [membersKey, shardKey, drainingKey],
      arguments: [localMember, String(LEASE_TTL_MS)],
    })) as [member: string, ttlMs: number] | null;
    if (!placement || !ready()) throw new Error('No active gateway replica.');

    const [member, ttlMs] = placement;
    if (member === localMember) {
      forwardingHints.delete(shardKey);
      return admitLocalRequest(shardKey, tenantId, cancelRequest);
    }

    const peer = verifyPeer(member);
    const peerOrigin = resolvePeerOrigin
      ? await resolvePeerOrigin([peer.primary, ...peer.alternates], (challenge) =>
          peerProof(challenge, peer.replicaId),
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

  /**
   * Check live ownership for a state change that depends on it, such as taking over an
   * unfinished run under the PostgreSQL session lock. A cached destination is insufficient.
   */
  async function owns(tenantId: string) {
    const shardKey = keyForTenant(tenantId);
    const lease = localLeases.get(shardKey);
    if (!ready() || !lease) return false;

    const owner = await commands.get(shardKey);
    return ready() && owner === localMember && !lease.lifetime.signal.aborted;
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

  function admitLocalRequest(shardKey: string, tenantId: string, cancelRequest: () => void) {
    let lease = localLeases.get(shardKey);

    if (!lease) {
      lease = {
        lifetime: new AbortController(),
        cancelRequests: new Set(),
        retainUntil: tenantId === retainTenant ? Number.POSITIVE_INFINITY : 0,
      };
      localLeases.set(shardKey, lease);
      scheduleExpiry(shardKey, lease);
    }

    // Retention lets a caller keep affinity for work that outlives its HTTP response.
    lease.cancelRequests.add(cancelRequest);
    return {
      signal: lease.lifetime.signal,
      release(keepAliveMs = 0) {
        lease.cancelRequests.delete(cancelRequest);
        const now = performance.now();

        if (keepAliveMs) {
          lease.retainUntil = Math.max(lease.retainUntil, now + keepAliveMs);
        }
        if (isIdle(lease, now)) forgetLease(shardKey, lease);
      },
    };
  }

  // Local lease renewal and expiry

  async function renewLeases() {
    const startedAt = performance.now();
    const leases = [...localLeases.entries()];
    const lostIndexes = (await commands.eval(renewSlots, {
      keys: [membersKey, ...leases.map(([shardKey]) => shardKey)],
      arguments: [localMember, String(LEASE_TTL_MS)],
    })) as number[];

    // Start the local deadline before sending the renewal so network delays cannot
    // extend admission beyond Redis's TTL. The margin leaves room for local cancellation.
    ownershipDeadline = startedAt + LEASE_TTL_MS - LEASE_SAFETY_MARGIN_MS;
    const lost = new Set(lostIndexes);

    for (const [index, [shardKey, lease]] of leases.entries()) {
      // A request can release the lease while Redis is processing the renewal.
      if (localLeases.get(shardKey) !== lease) continue;

      // The script reports the one-based positions of leases that it could not renew.
      if (lost.has(index + 1) || performance.now() >= ownershipDeadline) {
        expireLease(shardKey, lease);
      } else if (isIdle(lease, startedAt)) {
        forgetLease(shardKey, lease);
      } else {
        scheduleExpiry(shardKey, lease);
      }
    }
  }

  function isIdle(lease: LocalLease, at: number) {
    return lease.cancelRequests.size === 0 && lease.retainUntil <= at;
  }

  function scheduleExpiry(shardKey: string, lease: LocalLease) {
    clearTimeout(lease.expiryTimer);
    const remainingMs = ownershipDeadline - performance.now();
    lease.expiryTimer = setTimeout(() => expireLease(shardKey, lease), remainingMs).unref();
  }

  // Forgetting an idle lease stops local renewal. Redis can still use its current placement.
  function forgetLease(shardKey: string, lease: LocalLease) {
    if (localLeases.get(shardKey) !== lease) return false;

    clearTimeout(lease.expiryTimer);
    localLeases.delete(shardKey);
    return true;
  }

  function expireLease(shardKey: string, lease: LocalLease) {
    if (!forgetLease(shardKey, lease)) return;

    lease.lifetime.abort();
    for (const cancel of lease.cancelRequests) cancel();
    if (running) log.warn('Gateway slot lease lost', { activeRequests: lease.cancelRequests.size });
  }

  return { replicaId, peerProof, ready, start, route, owns, drain, close };
}
