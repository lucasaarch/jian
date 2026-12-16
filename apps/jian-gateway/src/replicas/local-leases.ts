/**
 * Tracks locally admitted work under Redis shard leases. It owns expiry deadlines,
 * request cancellation, and affinity retained after a response has closed.
 */
export const LEASE_TTL_MS = 6_000;
export const LEASE_SAFETY_MARGIN_MS = 1_500;

type LocalLease = {
  lifetime: AbortController;
  cancelRequests: Set<() => void>;
  retainUntil: number;
  expiryTimer?: NodeJS.Timeout;
};

export function createLocalShardLeases({
  retainTenant,
  renewRedisLeases,
  onLeaseExpired,
}: {
  retainTenant?: string;
  renewRedisLeases(shardKeys: string[]): Promise<number[]>;
  onLeaseExpired(activeRequests: number): void;
}) {
  const localLeases = new Map<string, LocalLease>();
  let ownershipDeadline = 0;

  function ready() {
    return performance.now() < ownershipDeadline;
  }

  function admit(shardKey: string, tenantId: string, cancelRequest: () => void) {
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

  async function renew() {
    const startedAt = performance.now();
    const leases = [...localLeases.entries()];
    const lostIndexes = new Set(await renewRedisLeases(leases.map(([shardKey]) => shardKey)));

    // Start the local deadline before sending the renewal so network delays cannot
    // extend admission beyond Redis's TTL. The margin leaves room for local cancellation.
    ownershipDeadline = startedAt + LEASE_TTL_MS - LEASE_SAFETY_MARGIN_MS;

    for (const [index, [shardKey, lease]] of leases.entries()) {
      // A request can release the lease while Redis is processing the renewal.
      if (localLeases.get(shardKey) !== lease) continue;

      // Redis reports one-based positions for leases it could not renew.
      if (lostIndexes.has(index + 1) || performance.now() >= ownershipDeadline) {
        expireLease(shardKey, lease);
      } else if (isIdle(lease, startedAt)) {
        forgetLease(shardKey, lease);
      } else {
        scheduleExpiry(shardKey, lease);
      }
    }
  }

  function signalFor(shardKey: string) {
    return localLeases.get(shardKey)?.lifetime.signal;
  }

  function expireAll() {
    for (const [shardKey, lease] of localLeases) expireLease(shardKey, lease);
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
    onLeaseExpired(lease.cancelRequests.size);
  }

  return { ready, admit, renew, signalFor, expireAll };
}
