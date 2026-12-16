import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { ChannelError, type ChannelScope } from '#gateway/core/channels/channel.js';
import { channelInbox, channels, contacts } from '#gateway/platform/database/schema.js';
import {
  agentScope,
  type ChannelStore,
  type ChannelTransaction,
  scopedChannel,
} from './channel-store.js';

const now = sql`floor(extract(epoch from clock_timestamp()) * 1000)::bigint`;
const leaseMs = 145_000;

/**
 * One contact can have only one conversation turn in flight. Keep the short-lived
 * claim in the durable inbox so inference does not reserve a PostgreSQL connection.
 */
export async function claimContact(store: ChannelStore, scope: ChannelScope, contactId: string) {
  const id = `contact-lease:${scope.channelId}:${contactId}`;
  const owner = randomUUID();
  const key = and(
    eq(channelInbox.id, id),
    eq(channelInbox.tenantId, scope.tenantId),
    eq(channelInbox.profileId, scope.agentId),
    eq(channelInbox.channelId, scope.channelId),
  );
  const message = sql`jsonb_build_object('owner', ${owner}::text, 'until', ${now} + ${leaseMs})`;
  const [claimed] = await store.db
    .insert(channelInbox)
    .values({
      id,
      tenantId: scope.tenantId,
      profileId: scope.agentId,
      channelId: scope.channelId,
      generation: 0,
      status: 'discarded',
      message,
    })
    .onConflictDoUpdate({
      target: channelInbox.id,
      set: { message },
      setWhere: and(key, sql`(${channelInbox.message}->>'until')::bigint <= ${now}`),
    })
    .returning({ id: channelInbox.id });
  if (!claimed) return null;
  const owned = and(key, sql`${channelInbox.message}->>'owner' = ${owner}`);
  // Interactive tool calls may wait for an owner decision longer than the initial lease.
  const stop = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  return {
    watch(signal: AbortSignal, isOwner: boolean) {
      const allowed = store.db
        .select({ id: contacts.id })
        .from(contacts)
        .innerJoin(channels, eq(channels.id, contacts.channelId))
        .where(
          and(
            scopedChannel(scope),
            eq(channels.enabled, true),
            agentScope(contacts, scope),
            eq(contacts.id, contactId),
            eq(contacts.aiEnabled, true),
            eq(contacts.status, 'approved'),
            eq(contacts.isOwner, isOwner),
          ),
        );
      let renewing = false;
      heartbeat = setInterval(async () => {
        if (renewing || stop.signal.aborted) return;
        renewing = true;
        try {
          const [renewed] = await store.db
            .update(channelInbox)
            .set({ message })
            .where(
              and(
                owned,
                sql`(${channelInbox.message}->>'until')::bigint > ${now}`,
                sql`exists (${allowed})`,
              ),
            )
            .returning({ id: channelInbox.id });
          if (!renewed) stop.abort();
        } catch {
          stop.abort();
        } finally {
          renewing = false;
        }
      }, 5000);
      heartbeat.unref();
      return AbortSignal.any([signal, stop.signal]);
    },
    async fence(tx: ChannelTransaction) {
      const [lease] = await tx
        .select({ id: channelInbox.id })
        .from(channelInbox)
        .where(and(owned, sql`(${channelInbox.message}->>'until')::bigint > ${now}`))
        .for('update');
      if (!lease) throw new ChannelError(409, 'This contact turn is no longer current.');
    },
    async release() {
      clearInterval(heartbeat);
      stop.abort();
      await store.db.delete(channelInbox).where(owned);
    },
  };
}
