/**
 * Database fence for a provider connection. An agent channel and a personal
 * plugin account use the same linked-device protocol with distinct records.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import { communicationConnections as channels } from '#gateway/schema.js';

export type ChannelRow = typeof channels.$inferSelect;
export type ChannelLease = ChannelRow & { leaseId: string };
const duration = 18_000;

export function secretScope(row: Pick<ChannelRow, 'tenantId' | 'agentId' | 'id'>, purpose: string) {
  return `channel:${row.tenantId}:${row.agentId}:${row.id}:${purpose}`;
}

export function channelFence(row: ChannelLease) {
  return and(
    eq(channels.id, row.id),
    eq(channels.tenantId, row.tenantId),
    eq(channels.agentId, row.agentId),
    eq(channels.generation, row.generation),
    eq(channels.leaseId, row.leaseId),
    eq(channels.desired, true),
    gt(channels.leaseUntil, sql`clock_timestamp()`),
  );
}

export async function connectionView(row: ChannelRow) {
  return {
    status: row.connection,
    accountId: row.address,
    qr: row.qr ? await credentials.open(secretScope(row, `qr:${row.generation}`), row.qr) : null,
    error: row.error,
    retrying: row.desired && row.connection === 'error',
  };
}

function availableToClaim() {
  return and(
    gatewayTenantScope(channels.tenantId),
    eq(channels.type, 'whatsapp'),
    eq(channels.desired, true),
    lte(channels.nextConnectAt, sql`clock_timestamp()`),
    or(isNull(channels.leaseUntil), lt(channels.leaseUntil, sql`clock_timestamp()`)),
  );
}

export async function availableWhatsAppConnections(limit: number) {
  return db
    .select()
    .from(channels)
    .where(availableToClaim())
    .orderBy(channels.nextConnectAt)
    .limit(limit);
}

export async function claimWhatsApp(candidate: ChannelRow) {
  const leaseId = randomUUID();
  const [row] = await db
    .update(channels)
    .set({
      leaseId,
      leaseUntil: sql`clock_timestamp() + ${duration} * interval '1 millisecond'`,
      connection: 'connecting',
      qr: null,
      error: null,
    })
    .where(
      and(
        eq(channels.id, candidate.id),
        eq(channels.generation, candidate.generation),
        availableToClaim(),
      ),
    )
    .returning();
  return row ? { ...row, leaseId } : undefined;
}

export async function renewWhatsApp(row: ChannelLease) {
  const [updated] = await db
    .update(channels)
    .set({
      leaseUntil: sql`clock_timestamp() + ${duration} * interval '1 millisecond'`,
    })
    .where(channelFence(row))
    .returning({ id: channels.id });
  return Boolean(updated);
}

export async function updateWhatsApp(
  row: ChannelLease,
  patch: Partial<
    Pick<
      ChannelRow,
      | 'connection'
      | 'address'
      | 'label'
      | 'error'
      | 'qr'
      | 'secret'
      | 'leaseId'
      | 'leaseUntil'
      | 'desired'
      | 'nextConnectAt'
    >
  >,
) {
  const [updated] = await db
    .update(channels)
    .set(patch)
    .where(channelFence(row))
    .returning({ id: channels.id });
  return Boolean(updated);
}
