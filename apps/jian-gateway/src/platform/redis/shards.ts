import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createClient } from '@redis/client';
import type { Logger } from '../../core/ports/index.js';
import { LOCAL_TENANT_ID } from '../../core/tenancy/tenant.js';
import { drainMember, leaveCluster, locateSlot, renewSlots, tenantSlot } from './slot-leases.js';

const TTL_MS = 6_000;
const RENEW_MS = 1_500;
const SAFETY_MS = 1_500;

type ActiveSlot = {
  lifetime: AbortController;
  requests: Set<() => void>;
  until: number;
  deadline: NodeJS.Timeout;
};
type Remote = { member: string; origin: string; expires: number };

export class RedisShards {
  readonly replicaId = randomUUID();
  private readonly commands;
  private readonly subscriber;
  private readonly key: Buffer;
  private readonly members: string;
  private readonly member: string;
  private readonly active = new Map<string, ActiveSlot>();
  private readonly remote = new Map<string, Remote>();
  private heartbeat?: NodeJS.Timeout;
  private running = false;
  private validUntil = 0;

  constructor(
    redisUrl: string,
    origin: string,
    masterKey: string,
    mode: string,
    private readonly logger: Logger,
  ) {
    this.key = createHmac('sha256', Buffer.from(masterKey, 'base64'))
      .update(`jian:replicas:v1:${mode}`)
      .digest();
    this.members = `jian:{${this.sign('namespace').slice(0, 24)}}:replicas`;
    const address = `${this.replicaId}|${new URL(origin).origin}`;
    this.member = `${this.sign(address)}|${address}`;
    this.commands = createClient({
      url: redisUrl,
      disableOfflineQueue: true,
      commandOptions: { timeout: 1200, rejectInFlight: true },
      socket: {
        connectTimeout: 3000,
        reconnectStrategy: (attempt) =>
          this.running ? Math.min(200 * (attempt + 1), 3000) : false,
      },
    });
    this.subscriber = this.commands.duplicate();
    for (const client of [this.commands, this.subscriber]) {
      client.on('error', () => logger.warn('Gateway replica Redis connection failed'));
    }
  }

  private sign(value: string) {
    return createHmac('sha256', this.key).update(value).digest('hex');
  }

  // Never forward a tenant's bearer token to an unsigned address from Redis.
  private verify(member: string) {
    const [signature, id, origin, ...extra] = member.split('|');
    if (
      !signature ||
      !id ||
      !origin ||
      extra.length ||
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(this.sign(`${id}|${origin}`)))
    )
      throw new Error('Invalid gateway replica.');
    return origin;
  }

  get ready() {
    return this.running && this.commands.isReady && performance.now() < this.validUntil;
  }

  async start() {
    try {
      await Promise.all([this.commands.connect(), this.subscriber.connect()]);
      await this.subscriber.subscribe(this.members, (member) => {
        for (const [key, peer] of this.remote) if (peer.member === member) this.remote.delete(key);
      });
      await this.renew();
      this.running = true;
      this.heartbeat = setInterval(
        () => void this.renew().catch(() => this.logger.warn('Gateway slot renewal failed')),
        RENEW_MS,
      );
      this.heartbeat.unref();
      this.logger.info('Gateway tenant sharding enabled');
    } catch {
      await this.close();
      throw new Error('Could not join the gateway replica group.');
    }
  }

  private expire(key: string, slot: ActiveSlot) {
    if (this.active.get(key) !== slot) return;
    clearTimeout(slot.deadline);
    this.active.delete(key);
    slot.lifetime.abort();
    for (const stop of slot.requests) stop();
    if (this.running)
      this.logger.warn('Gateway slot lease lost', { activeRequests: slot.requests.size });
  }

  private async renew() {
    const start = performance.now();
    const entries = [...this.active.entries()];
    const lost = (await this.commands.eval(renewSlots, {
      keys: [this.members, ...entries.map(([key]) => key)],
      arguments: [this.member, String(TTL_MS)],
    })) as number[];
    this.validUntil = start + TTL_MS - SAFETY_MS;
    const expired = new Set(lost);
    for (const [index, [key, slot]] of entries.entries()) {
      if (slot !== this.active.get(key)) continue;
      if (expired.has(index + 1) || performance.now() >= this.validUntil) this.expire(key, slot);
      else if (slot.requests.size === 0 && slot.until <= start) {
        clearTimeout(slot.deadline);
        this.active.delete(key);
      } else {
        clearTimeout(slot.deadline);
        slot.deadline = setTimeout(
          () => this.expire(key, slot),
          this.validUntil - performance.now(),
        ).unref();
      }
    }
  }

  // An early takeover of an unfinished run needs fresh evidence under the
  // Postgres session lock. A cached forwarding hint is never sufficient.
  async owns(tenant: string) {
    const key = `${this.members}:slot:${tenantSlot(tenant)}`;
    const slot = this.active.get(key);
    if (!this.ready || !slot) return false;
    const owner = await this.commands.get(key);
    return this.ready && owner === this.member && !slot.lifetime.signal.aborted;
  }

  async route(tenant: string, stop: () => void) {
    if (!this.ready) throw new Error('Gateway replica unavailable.');
    const key = `${this.members}:slot:${tenantSlot(tenant)}`;
    const now = performance.now();
    const cached = this.remote.get(key);
    if (cached && cached.expires > now) return { origin: cached.origin };
    const result = (await this.commands.eval(locateSlot, {
      keys: [this.members, key, `${this.members}:draining`],
      arguments: [this.member, String(TTL_MS)],
    })) as [string, number] | null;
    if (!result || !this.ready) throw new Error('No active gateway replica.');
    const [member, ttl] = result;
    if (member !== this.member) {
      const origin = this.verify(member);
      // A missed Pub/Sub departure can only leave a short-lived routing hint.
      // The destination still checks its lease before accepting any command.
      this.remote.set(key, { member, origin, expires: now + Math.min(ttl - SAFETY_MS, 500) });
      return { origin };
    }
    this.remote.delete(key);
    let slot = this.active.get(key);
    if (!slot) {
      const created: ActiveSlot = {
        lifetime: new AbortController(),
        requests: new Set(),
        // A self-hosted installation has a single tenant. Retain its machine
        // while it is alive so background shell jobs remain reachable.
        until: tenant === LOCAL_TENANT_ID ? Number.POSITIVE_INFINITY : 0,
        deadline: setTimeout(
          () => this.expire(key, created),
          this.validUntil - performance.now(),
        ).unref(),
      };
      slot = created;
      this.active.set(key, slot);
    }
    slot.requests.add(stop);
    return {
      signal: slot.lifetime.signal,
      release: (keepAliveMs = 0) => {
        slot.requests.delete(stop);
        if (keepAliveMs) slot.until = Math.max(slot.until, performance.now() + keepAliveMs);
        if (
          !slot.requests.size &&
          slot.until <= performance.now() &&
          this.active.get(key) === slot
        ) {
          this.active.delete(key);
          clearTimeout(slot.deadline);
        }
      },
    };
  }

  async drain(durationMs: number) {
    if (!this.running) return;
    await this.commands
      .eval(drainMember, {
        keys: [this.members, `${this.members}:draining`],
        arguments: [this.member, String(durationMs + TTL_MS)],
      })
      .catch(() => this.logger.warn('Could not announce replica shutdown'));
  }

  async close() {
    const joined = this.running;
    this.running = false;
    clearInterval(this.heartbeat);
    for (const [key, slot] of this.active) this.expire(key, slot);
    this.remote.clear();
    if (joined)
      await this.commands
        .eval(leaveCluster, {
          keys: [this.members, `${this.members}:draining`],
          arguments: [this.member],
        })
        .catch(() => this.logger.warn('Gateway replica registration will expire'));
    if (this.subscriber.isOpen) this.subscriber.destroy();
    if (this.commands.isOpen) this.commands.destroy();
  }
}
