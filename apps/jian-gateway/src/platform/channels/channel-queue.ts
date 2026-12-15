import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AgentScope,
  ChannelError,
  type Incoming,
  incomingSchema,
} from '../../core/channels/channel.js';
import type { CommunicationRunner } from '../../core/communications/runner.js';
import type { Logger } from '../../core/ports/index.js';
import {
  channelConnections,
  channelInbox,
  channels,
  contacts,
  deliveries,
  emailThreads,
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
const inboxPayload = incomingSchema.extend({ contactId: z.uuid() });
const retryPauseMs = 20_000;

export class ChannelQueue {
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
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
      const reply = await this.run({
        ...scope,
        conversationId: current.sessionId ?? undefined,
        requestId: inbox.id,
        source: 'channel',
        text: incoming.text,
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
      .set({ status })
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
      .where(eq(channelInbox.status, 'pending'))
      .orderBy(asc(channelInbox.receivedAt))
      .limit(24);
    const now = Date.now();
    for (const [id, after] of this.retries) if (after <= now) this.retries.delete(id);
    for (const { inbox, channel } of batch) {
      if (signal.aborted) break;
      if (this.retries.has(inbox.id)) continue;
      try {
        await this.acceptTurn(channel, inbox, signal);
      } catch {
        this.retries.set(inbox.id, now + retryPauseMs);
        if (!signal.aborted)
          this.logger.warn('Channel message will be retried', { channelId: channel.id });
      }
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
      .orderBy(asc(deliveries.createdAt))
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
