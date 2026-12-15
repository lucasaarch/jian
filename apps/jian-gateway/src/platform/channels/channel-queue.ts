import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AgentScope,
  ChannelError,
  type Incoming,
  incomingSchema,
} from '../../core/channels/channel.js';
import type {
  CommunicationAttachment,
  CommunicationRunner,
} from '../../core/communications/runner.js';
import type { Logger } from '../../core/ports/index.js';
import { visibleFiles } from '../database/postgres-conversation-files.js';
import {
  channelConnections,
  channelInbox,
  channels,
  contacts,
  deliveries,
  emailThreads,
  mediaAssets,
  messages,
} from '../database/schema.js';
import {
  agentScope,
  type ChannelRow,
  type ChannelStore,
  type ChannelTransaction,
  channelScope,
  scopedChannel,
  stableId,
} from './channel-store.js';
import { claimContact } from './contact-lease.js';

type Delivery = typeof deliveries.$inferSelect;
const inboxPayload = incomingSchema.extend({
  contactId: z.uuid(),
  originalAudio: z
    .object({
      data: z.string(),
      filename: z.string(),
      mediaType: z.string(),
      transcript: z.string().optional(),
      voice: z.boolean(),
    })
    .optional(),
  attachment: z
    .object({
      type: z.enum(['image', 'file']),
      filename: z.string(),
      mediaType: z.string(),
      data: z.string(),
    })
    .optional(),
});
const retryPauseMs = 20_000;

export class ChannelQueue {
  private readonly active = new Map<string, Promise<void>>();
  async drain() {
    await Promise.allSettled(this.active.values());
  }

  private readonly retries = new Map<string, number>();

  constructor(
    private readonly store: ChannelStore,
    private readonly run: CommunicationRunner,
    private readonly logger: Logger,
    private readonly send: (
      channel: ChannelRow,
      delivery: Delivery,
      signal: AbortSignal,
    ) => Promise<string | null>,
    private readonly canSend: (channel: ChannelRow) => boolean,
    private readonly receiveMedia: (
      channel: ChannelRow,
      incoming: Incoming,
      signal: AbortSignal,
    ) => Promise<{ text: string; attachment?: CommunicationAttachment }>,
    private readonly typing: (
      channel: ChannelRow,
      address: string,
      generation: number,
      signal: AbortSignal,
    ) => void,
  ) {}

  private async acceptTurn(
    channel: ChannelRow,
    inbox: typeof channelInbox.$inferSelect,
    signal: AbortSignal,
  ) {
    const incoming = inboxPayload.safeParse(inbox.message).data;
    if (!incoming) return this.discard(inbox);
    const scope = channelScope(channel);
    const lease = await claimContact(this.store, scope, incoming.contactId);
    if (!lease) return;
    const db = this.store.db;
    try {
      const [pending] = await db
        .select({ id: channelInbox.id })
        .from(channelInbox)
        .where(
          and(
            eq(channelInbox.id, inbox.id),
            eq(channelInbox.tenantId, inbox.tenantId),
            eq(channelInbox.status, 'pending'),
          ),
        );
      if (!pending) return;
      const [current] = await db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.id, incoming.contactId),
            agentScope(contacts, scope),
            eq(contacts.channelId, channel.id),
          ),
        );
      const [active] = await db
        .select()
        .from(channels)
        .where(and(scopedChannel(scope), eq(channels.enabled, true)));
      if (!current || !active || current.status === 'blocked') return this.discard(inbox);
      if (current.status !== 'approved' || !current.aiEnabled) return;
      if (inbox.generation) {
        const [pairing] = await db
          .select()
          .from(channelConnections)
          .where(
            and(
              eq(channelConnections.channelId, channel.id),
              eq(channelConnections.tenantId, scope.tenantId),
              eq(channelConnections.generation, inbox.generation),
              eq(channelConnections.desired, true),
            ),
          );
        if (!pairing) return this.discard(inbox);
      }
      const timeout =
        channel.type === 'telegram' || channel.type === 'whatsapp'
          ? lease.watch(signal, current.isOwner)
          : AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
      if (channel.type === 'whatsapp' || channel.type === 'telegram')
        this.typing(channel, incoming.address, inbox.generation, timeout);
      if (channel.type === 'whatsapp' && incoming.media) {
        const resolved = await this.receiveMedia(channel, incoming, timeout);
        timeout.throwIfAborted();
        Object.assign(incoming, resolved, { media: undefined });
        // Preserve exactly the same input across a resumed turn, even after the download expires.
        await db.transaction(async (tx) => {
          await lease.fence(tx);
          await tx
            .update(channelInbox)
            .set({ message: incoming })
            .where(
              and(
                eq(channelInbox.id, inbox.id),
                eq(channelInbox.tenantId, scope.tenantId),
                eq(channelInbox.channelId, channel.id),
                eq(channelInbox.status, 'pending'),
              ),
            );
        });
      }
      const reply = await this.run({
        ...scope,
        conversationId: current.sessionId ?? undefined,
        requestId: inbox.id,
        source: 'channel',
        sender:
          channel.type === 'telegram' || channel.type === 'whatsapp'
            ? {
                contactId: current.id,
                personId: current.personId,
                channel: channel.type,
                group: current.scope === 'group',
                isOwner: current.scope === 'direct' && current.isOwner,
              }
            : undefined,
        text: incoming.text,
        attachment: incoming.attachment,
        originalAudio: incoming.originalAudio,
        signal: timeout,
      });
      await db.transaction(async (tx) => {
        await lease.fence(tx);
        await tx
          .update(contacts)
          .set({
            sessionId: reply.conversationId,
            heldMessageId: null,
            heldMessage: null,
            heldChannelMessage: null,
            agentTurns: sql`${contacts.agentTurns} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              agentScope(contacts, scope),
              eq(contacts.id, current.id),
              eq(contacts.channelId, channel.id),
            ),
          );
        if (channel.type === 'whatsapp') {
          const ids = await replyMedia(tx, scope, reply);
          for (const [mediaId, sourceRunId] of ids) {
            await tx
              .insert(deliveries)
              .values({
                id: stableId('channel-media', inbox.id, mediaId),
                profileId: scope.agentId,
                tenantId: scope.tenantId,
                channelId: channel.id,
                chatId: incoming.address,
                mediaId,
                sourceRunId,
                // now() is constant inside a transaction. Preserve tool order instead of UUID order.
                createdAt: sql`clock_timestamp()`,
                status: 'pending',
                connectionGeneration: inbox.generation || null,
              })
              .onConflictDoNothing();
          }
        }
        const remoteText = reply.text.trim().slice(0, 16000);
        if (channel.type !== 'api' && remoteText) {
          await this.saveThread(tx, channel, incoming);
          await tx
            .insert(deliveries)
            .values({
              id: stableId('channel-reply', inbox.id),
              profileId: scope.agentId,
              tenantId: scope.tenantId,
              channelId: channel.id,
              notice: remoteText,
              createdAt: sql`clock_timestamp()`,
              chatId: incoming.address,
              runId: reply.runId,
              status: 'pending',
              connectionGeneration: inbox.generation || null,
            })
            .onConflictDoNothing();
        }
        await this.finishInbox(tx, inbox, 'submitted');
      });
    } finally {
      await lease.release();
    }
  }

  private async discard(inbox: typeof channelInbox.$inferSelect) {
    await this.store.db.transaction((tx) => this.finishInbox(tx, inbox, 'discarded'));
  }

  private async saveThread(tx: ChannelTransaction, channel: ChannelRow, incoming: Incoming) {
    if (channel.type !== 'email') return;
    const reference = incoming.messageId ?? '';
    await tx
      .insert(emailThreads)
      .values({
        tenantId: channel.tenantId,
        channelId: channel.id,
        chatId: incoming.address,
        subject: incoming.subject ?? '',
        messageId: reference,
        references: reference,
      })
      .onConflictDoUpdate({
        target: [emailThreads.channelId, emailThreads.chatId],
        set: {
          subject: incoming.subject ?? '',
          messageId: reference,
          references: reference,
          updatedAt: new Date(),
        },
        where: eq(emailThreads.tenantId, channel.tenantId),
      });
  }

  private async finishInbox(
    tx: ChannelTransaction,
    entry: typeof channelInbox.$inferSelect,
    status: 'submitted' | 'discarded',
  ) {
    await tx
      .update(channelInbox)
      .set({
        status,
        message: sql`${channelInbox.message} - 'media' - 'attachment' - 'originalAudio'`,
      })
      .where(
        and(
          eq(channelInbox.id, entry.id),
          eq(channelInbox.tenantId, entry.tenantId),
          eq(channelInbox.channelId, entry.channelId),
        ),
      );
  }

  async processInbox(signal: AbortSignal) {
    const batch = await this.store.db
      .select({ inbox: channelInbox, channel: channels })
      .from(channelInbox)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelInbox.channelId),
          eq(channels.tenantId, channelInbox.tenantId),
          eq(channels.profileId, channelInbox.profileId),
          eq(channels.enabled, true),
          isNull(channels.revokedAt),
        ),
      )
      .innerJoin(
        contacts,
        and(
          sql`${contacts.id}::text = ${channelInbox.message}->>'contactId'`,
          eq(contacts.tenantId, channelInbox.tenantId),
          eq(contacts.channelId, channelInbox.channelId),
          eq(contacts.status, 'approved'),
          eq(contacts.aiEnabled, true),
        ),
      )
      .where(
        and(
          eq(channelInbox.status, 'pending'),
          sql`not exists (
        select 1 from channel_inbox earlier where earlier.tenant_id = ${channelInbox.tenantId}
          and earlier.channel_id = ${channelInbox.channelId} and earlier.status = 'pending'
          and earlier.message->>'contactId' = ${channelInbox.message}->>'contactId'
          and (earlier.received_at, earlier.id) < (${channelInbox.receivedAt},${channelInbox.id})
        )`,
        ),
      )
      .orderBy(asc(channelInbox.receivedAt))
      .limit(24);
    const now = Date.now();
    for (const [id, after] of this.retries) if (after <= now) this.retries.delete(id);
    for (const { inbox, channel } of batch) {
      if (signal.aborted || this.active.size >= 8) break;
      if (this.active.has(inbox.id) || this.retries.has(inbox.id)) continue;
      // Waiting for one contact's approval must not stall the entire inbox.
      const task = this.acceptTurn(channel, inbox, signal)
        .catch(() => {
          this.retries.set(inbox.id, Date.now() + retryPauseMs);
          if (!signal.aborted)
            this.logger.warn('Channel message will be retried', { channelId: channel.id });
        })
        .finally(() => this.active.delete(inbox.id));
      this.active.set(inbox.id, task);
    }
  }

  async queueContact(
    scope: AgentScope,
    contactId: string,
    text: string,
    requestId: string,
  ): Promise<{ deliveryId: string; status: Delivery['status'] }> {
    return this.store.db.transaction(async (tx) => {
      const [contact] = await tx
        .select()
        .from(contacts)
        .where(and(agentScope(contacts, scope), eq(contacts.id, contactId)))
        .for('key share');
      if (contact?.status !== 'approved' || contact.scope !== 'direct')
        throw new ChannelError(404, 'Approved direct contact not found.');
      const [channel] = await tx
        .select()
        .from(channels)
        .where(
          and(
            scopedChannel({ ...scope, channelId: contact.channelId }),
            eq(channels.enabled, true),
          ),
        );
      if (!channel || channel.type === 'api')
        throw new ChannelError(409, 'This contact cannot receive an outbound message.');
      const id = stableId('contact-delivery', scope.tenantId, scope.agentId, contactId, requestId);
      await tx
        .insert(deliveries)
        .values({
          id,
          tenantId: scope.tenantId,
          profileId: scope.agentId,
          channelId: contact.channelId,
          chatId: contact.chatId,
          notice: text,
          status: 'pending',
        })
        .onConflictDoNothing();
      const [row] = await tx
        .select()
        .from(deliveries)
        .where(
          and(
            eq(deliveries.id, id),
            eq(deliveries.tenantId, scope.tenantId),
            eq(deliveries.profileId, scope.agentId),
          ),
        );
      if (!row || row.notice !== text)
        throw new ChannelError(409, 'Delivery request ID already has different content.');
      return { deliveryId: id, status: row.status };
    });
  }

  async processDeliveries(signal: AbortSignal) {
    // A terminated sender may have sent the message externally before it could save a receipt.
    // Preserve that uncertainty instead of resending an action with no provider-side idempotency.
    await this.store.db
      .update(deliveries)
      .set({
        status: 'unknown',
        error: 'Delivery confirmation was interrupted.',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deliveries.status, 'sending'),
          sql`${deliveries.updatedAt} < now() - interval '2 minutes'`,
        ),
      );
    const rows = await this.store.db
      .select({ delivery: deliveries, channel: channels })
      .from(deliveries)
      .innerJoin(
        channels,
        and(
          eq(channels.id, deliveries.channelId),
          eq(channels.tenantId, deliveries.tenantId),
          eq(channels.profileId, deliveries.profileId),
          eq(channels.enabled, true),
          isNull(channels.revokedAt),
        ),
      )
      .where(eq(deliveries.status, 'pending'))
      .orderBy(asc(deliveries.createdAt), asc(deliveries.mediaId))
      .limit(64);
    for (const { delivery, channel } of rows) {
      if (signal.aborted) break;
      if (!this.canSend(channel)) continue;
      const scope = channelScope(channel);
      const where = and(
        eq(deliveries.id, delivery.id),
        eq(deliveries.tenantId, scope.tenantId),
        eq(deliveries.channelId, channel.id),
      );
      const [claimed] = await this.store.db
        .update(deliveries)
        .set({ status: 'sending', updatedAt: new Date() })
        .where(and(where, eq(deliveries.status, 'pending')))
        .returning({ id: deliveries.id });
      if (!claimed) continue;
      const [contact] = await this.store.db
        .select()
        .from(contacts)
        .where(
          and(
            agentScope(contacts, scope),
            eq(contacts.channelId, channel.id),
            eq(contacts.chatId, delivery.chatId),
            eq(contacts.status, 'approved'),
            eq(contacts.aiEnabled, true),
          ),
        )
        .limit(1);
      const active = await this.store.find(scope).catch(() => undefined);
      if (!contact || !active?.enabled) {
        await this.store.db
          .update(deliveries)
          .set({
            status: 'failed',
            error: 'The channel or contact is unavailable.',
            updatedAt: new Date(),
          })
          .where(where);
        continue;
      }
      if (delivery.connectionGeneration) {
        const [pairing] = await this.store.db
          .select({ id: channelConnections.channelId })
          .from(channelConnections)
          .where(
            and(
              eq(channelConnections.tenantId, scope.tenantId),
              eq(channelConnections.channelId, channel.id),
              eq(channelConnections.generation, delivery.connectionGeneration),
              gt(channelConnections.leaseUntil, Date.now()),
            ),
          );
        if (!pairing) {
          await this.store.db
            .update(deliveries)
            .set({ status: 'failed', error: 'The linked device changed.', updatedAt: new Date() })
            .where(where);
          continue;
        }
      }
      try {
        const receipt = await this.send(active, delivery, signal);
        await this.store.db
          .update(deliveries)
          .set({
            status: 'sent',
            remoteMessageIds: receipt ? [receipt] : [],
            updatedAt: new Date(),
          })
          .where(and(where, eq(deliveries.status, 'sending')));
      } catch {
        await this.store.db
          .update(deliveries)
          .set({
            status: 'unknown',
            error: 'The channel provider did not confirm delivery.',
            updatedAt: new Date(),
          })
          .where(and(where, eq(deliveries.status, 'sending')));
        this.logger.warn('Channel delivery confirmation failed', {
          channelId: channel.id,
          deliveryId: delivery.id,
        });
      }
    }
  }
}

// The stored results survive a worker restart. Unreferenced assets from failed attempts
// and IDs returned by unrelated tools must never be forwarded to the contact.
async function replyMedia(
  tx: ChannelTransaction,
  scope: AgentScope,
  reply: { conversationId: string; runId: string },
) {
  const requested = new Map<string, string>();
  const rows = await tx
    .select({ content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, scope.tenantId),
        eq(messages.profileId, scope.agentId),
        eq(messages.runId, reply.runId),
        eq(messages.sessionId, reply.conversationId),
        eq(messages.role, 'user'),
        sql`${messages.content}::json->'message'->>'role' = 'tool'`,
      ),
    )
    .orderBy(asc(messages.seq));
  for (const row of rows) {
    const { message } = JSON.parse(row.content);
    for (const part of message.content) {
      if (part.type !== 'tool-result' || part.isError) continue;
      const output = part.output;
      const id =
        part.toolName === 'generate_image'
          ? output?.imageId
          : part.toolName === 'generate_speech'
            ? output?.audioId
            : part.toolName === 'send_conversation_file'
              ? (output?.audioId ?? output?.imageId ?? output?.fileId)
              : undefined;
      if (z.uuid().safeParse(id).success && !requested.has(id)) requested.set(id, part.toolName);
    }
  }
  const ids = new Map<string, string>();
  if (!requested.size) return ids;
  const assets = await tx
    .select({ id: mediaAssets.id, key: mediaAssets.sourceKey, run: mediaAssets.runId })
    .from(mediaAssets)
    .where(
      and(
        visibleFiles({ ...scope, conversationId: reply.conversationId }),
        inArray(mediaAssets.id, [...requested.keys()]),
      ),
    );
  const available = new Map(assets.map((asset) => [asset.id, asset]));
  for (const [id, tool] of requested) {
    const asset = available.get(id);
    if (!asset?.run) continue;
    if (
      tool === 'send_conversation_file' ||
      (asset.run === reply.runId &&
        asset.key === `generated-${tool === 'generate_image' ? 'image' : 'audio'}:${id}`)
    )
      ids.set(id, asset.run);
  }
  return ids;
}
