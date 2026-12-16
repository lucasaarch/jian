/**
 * Scoped channel records and durable connection leases. The administrative
 * routes replace the generation on reconnection, which fences callbacks from
 * earlier sockets even if a different replica handles the next request.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { readTurnAgent } from '#gateway/features/conversations/turn-state.js';
import {
  type ChannelRow,
  connectionView,
  secretScope,
} from '#gateway/features/transports/connections.js';
import {
  configureTelegram,
  deleteTelegramWebhook,
  telegramIdentity,
} from '#gateway/features/transports/telegram.js';
import { communicationConnections as channels } from '#gateway/schema.js';
import {
  type AgentScope,
  ChannelError,
  type ChannelPatch,
  type ChannelScope,
  type ConnectChannel,
} from './protocol.js';
import { revokeChannelJobs } from './revocation.js';

function forAgent(scope: AgentScope) {
  return and(eq(channels.tenantId, scope.tenantId), eq(channels.agentId, scope.agentId));
}

export function channelScope(scope: ChannelScope) {
  return and(forAgent(scope), eq(channels.id, scope.channelId));
}

function view(row: ChannelRow) {
  return {
    id: row.id,
    type: row.type,
    address: row.address,
    handle: row.label,
    enabled: row.enabled,
    allowAllContacts: row.allowAllContacts,
    createdAt: row.createdAt.toISOString(),
    webhookPath: row.type === 'telegram' ? `/hooks/telegram/${row.id}` : null,
  };
}

export async function listChannels(scope: AgentScope) {
  await readTurnAgent(scope);
  const rows = await db
    .select()
    .from(channels)
    .where(and(forAgent(scope), eq(channels.personal, false)))
    .orderBy(asc(channels.createdAt));
  return rows.map(view);
}

async function readChannel(scope: ChannelScope) {
  const [row] = await db
    .select()
    .from(channels)
    .where(and(channelScope(scope), eq(channels.personal, false)));
  if (!row) throw new ChannelError(404, 'Channel not found.');
  return row;
}

export async function connectChannel(scope: AgentScope, input: ConnectChannel) {
  await readTurnAgent(scope);
  const identity = input.type === 'telegram' ? await telegramIdentity(input.botToken) : undefined;
  const [previous] = identity
    ? await db
        .select()
        .from(channels)
        .where(
          and(
            forAgent(scope),
            eq(channels.type, 'telegram'),
            eq(channels.personal, false),
            eq(channels.address, identity.id),
            eq(channels.desired, false),
          ),
        )
    : [];
  const id = previous?.id ?? randomUUID();
  const channel = { ...scope, id };
  const hookToken = input.type === 'telegram' ? randomBytes(32).toString('hex') : undefined;
  const secret =
    input.type === 'telegram'
      ? await credentials.seal(
          secretScope(channel, 'telegram'),
          JSON.stringify({
            token: input.botToken,
            origin: input.webhookBaseUrl,
            hookToken,
          }),
        )
      : undefined;
  const [row] = previous
    ? await db
        .update(channels)
        .set({
          generation: randomUUID(),
          secret,
          error: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channels.id, previous.id),
            eq(channels.generation, previous.generation),
            or(
              eq(channels.connection, 'error'),
              lt(channels.updatedAt, sql`clock_timestamp() - interval '20 seconds'`),
            ),
          ),
        )
        .returning()
    : await db
        .insert(channels)
        .values({
          ...channel,
          type: input.type,
          address: identity?.id,
          label: identity?.username,
          secret,
          connection: input.type === 'telegram' ? 'disconnected' : 'connecting',
          desired: input.type === 'whatsapp',
        })
        .onConflictDoNothing()
        .returning();
  if (!row) throw new ChannelError(409, 'That channel is already connected or connecting.');

  if (input.type === 'telegram') {
    if (!hookToken) throw new Error('Telegram webhook secret is unavailable.');
    try {
      await configureTelegram(input.botToken, input.webhookBaseUrl, id, hookToken);
      const [saved] = await db
        .update(channels)
        .set({ desired: true, connection: 'connected' })
        .where(and(eq(channels.id, id), eq(channels.generation, row.generation)))
        .returning();
      if (!saved) throw new ChannelError(409, 'The Telegram connection was superseded.');
      return { channel: view(saved) };
    } catch (error) {
      await db
        .update(channels)
        .set({ connection: 'error', error: 'Telegram setup failed. Retry connecting.' })
        .where(and(eq(channels.id, id), eq(channels.generation, row.generation)));
      throw error;
    }
  }
  return { channel: view(row) };
}

export async function patchChannel(scope: ChannelScope, patch: ChannelPatch) {
  await readChannel(scope);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(channels)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(channelScope(scope), eq(channels.personal, false)))
      .returning();
    if (!row) throw new ChannelError(404, 'Channel not found.');
    if (patch.enabled === false) await revokeChannelJobs(tx, scope, { channelId: row.id });
    return view(row);
  });
}

export async function readConnection(scope: ChannelScope) {
  return connectionView(await readChannel(scope));
}

export async function setConnection(scope: ChannelScope, desired: boolean) {
  const current = await readChannel(scope);
  if (current.type === 'telegram') return connectionView(current);

  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(channels)
      .set({
        desired,
        generation: randomUUID(),
        connection: desired ? 'connecting' : 'disconnected',
        nextConnectAt: new Date(),
        leaseId: null,
        leaseUntil: null,
        qr: null,
        error: null,
      })
      .where(and(channelScope(scope), eq(channels.generation, current.generation)))
      .returning();
    if (!updated) throw new ChannelError(409, 'The connection changed. Refresh and try again.');
    if (!desired) await revokeChannelJobs(tx, scope, { channelId: updated.id });
    return updated;
  });
  return connectionView(row);
}

export async function disconnectChannel(scope: ChannelScope) {
  const row = await readChannel(scope);
  if (row.type === 'telegram' && row.secret) await deleteTelegramWebhook(row);
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(channelScope(scope), eq(channels.generation, row.generation)))
      .for('update');
    if (!current) throw new ChannelError(409, 'The connection changed. Refresh and try again.');
    await revokeChannelJobs(tx, scope, { channelId: row.id });
    await tx.delete(channels).where(eq(channels.id, row.id));
  });
}
