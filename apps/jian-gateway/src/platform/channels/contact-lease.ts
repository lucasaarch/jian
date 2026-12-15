import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { ChannelError, type ChannelScope } from '../../core/channels/channel.js';
import { channelInbox } from '../database/schema.js';
import type { ChannelStore, ChannelTransaction } from './channel-store.js';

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
  return {
    async fence(tx: ChannelTransaction) {
      const [lease] = await tx
        .select({ id: channelInbox.id })
        .from(channelInbox)
        .where(and(owned, sql`(${channelInbox.message}->>'until')::bigint > ${now}`))
        .for('update');
      if (!lease) throw new ChannelError(409, 'This contact turn is no longer current.');
    },
    async release() {
      await store.db.delete(channelInbox).where(owned);
    },
  };
}
