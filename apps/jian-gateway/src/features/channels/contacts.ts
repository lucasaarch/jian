/**
 * Persist channel inbox receipts before starting an agent turn. The channel
 * row fences which socket can accept an event. Contact approval and inbox
 * claims are serialized so unapproved messages cannot be picked up by a worker.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNull, max, ne, or, sql } from 'drizzle-orm';
import { db, type JianTransaction } from '#gateway/database/default.js';
import { lockConversation, readTurnAgent } from '#gateway/features/conversations/turn-state.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import {
  type ChannelLease,
  type ChannelRow,
  channelFence,
} from '#gateway/features/transports/connections.js';
import {
  agents,
  communicationConnections as channels,
  channelContacts as contacts,
  conversationMessages,
  conversations,
  channelInbox as inbox,
  backgroundJobs as jobs,
} from '#gateway/schema.js';
import { type AgentScope, ChannelError, type ContactPatch, type Incoming } from './protocol.js';
import { revokeChannelJobs } from './revocation.js';

type ContactRow = typeof contacts.$inferSelect;
type Scope = AgentScope & { contactId: string };

function byAgent({ tenantId, agentId }: AgentScope) {
  return and(eq(contacts.tenantId, tenantId), eq(contacts.agentId, agentId));
}

function scopedContact({ contactId, ...scope }: Scope) {
  return and(byAgent(scope), eq(contacts.id, contactId));
}

function view(row: ContactRow) {
  return {
    id: row.id,
    channelId: row.channelId,
    personId: row.personId,
    isOwner: row.owner,
    scope: row.scope,
    address: row.handle ?? row.chatId,
    title: row.displayName,
    status: row.status,
    aiEnabled: row.aiReplies,
    conversationId: row.conversationId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listContacts(scope: AgentScope) {
  await readTurnAgent(scope);
  const rows = await db
    .select()
    .from(contacts)
    .where(byAgent(scope))
    .orderBy(
      sql`array_position(array['pending','approved','blocked'], ${contacts.status}::text)`,
      desc(contacts.updatedAt),
    )
    .limit(500);
  return rows.map(view);
}

export async function contactAvatar(scope: Scope) {
  const [row] = await db
    .select({
      avatar: contacts.avatar,
      checked: contacts.avatarCheckedAt,
      status: contacts.status,
      enabled: channels.enabled,
      connection: channels.connection,
    })
    .from(contacts)
    .innerJoin(channels, eq(channels.id, contacts.channelId))
    .where(scopedContact(scope));
  if (!row) throw new ChannelError(404, 'Contact not found.');
  const fetching = !row.checked || row.checked.getTime() > Date.now() - 15_000;
  return {
    avatar: row.avatar,
    pending:
      !row.avatar &&
      fetching &&
      row.enabled &&
      row.connection === 'connected' &&
      row.status !== 'blocked',
  };
}

export function patchContact(scope: Scope, patch: ContactPatch) {
  return db.transaction(async (tx) => {
    // The agent row serializes owner reassignment and edits that link two contacts.
    await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)))
      .for('update');
    const [contact] = await tx.select().from(contacts).where(scopedContact(scope)).for('update');
    if (!contact) throw new ChannelError(404, 'Contact not found.');
    const status = patch.status ?? contact.status;
    if (patch.isOwner && (contact.scope !== 'direct' || status !== 'approved'))
      throw new ChannelError(400, 'The owner must be an approved direct contact.');

    if (patch.isOwner)
      await tx
        .update(contacts)
        .set({ owner: false })
        .where(and(byAgent(scope), eq(contacts.owner, true), ne(contacts.id, contact.id)));

    let personId = contact.personId;
    if (patch.linkTo === null && personId) {
      await tx
        .update(contacts)
        .set({ personId: null })
        .where(and(byAgent(scope), eq(contacts.personId, personId)));
      personId = null;
    } else if (patch.linkTo) {
      const [other] = await tx
        .select()
        .from(contacts)
        .where(scopedContact({ ...scope, contactId: patch.linkTo }))
        .for('update');
      if (
        !other ||
        other.channelId === contact.channelId ||
        other.scope !== 'direct' ||
        contact.scope !== 'direct'
      )
        throw new ChannelError(400, 'Choose a direct contact on a different channel.');
      personId = contact.personId ?? other.personId ?? randomUUID();
      const priorPeople = or(
        contact.personId ? eq(contacts.personId, contact.personId) : undefined,
        other.personId ? eq(contacts.personId, other.personId) : undefined,
        eq(contacts.id, other.id),
      );
      await tx
        .update(contacts)
        .set({ personId })
        .where(and(byAgent(scope), priorPeople));
    }

    const [saved] = await tx
      .update(contacts)
      .set({
        status,
        personId,
        owner: status === 'approved' && (patch.isOwner ?? contact.owner),
        aiReplies: patch.aiEnabled ?? contact.aiReplies,
        updatedAt: new Date(),
      })
      .where(scopedContact(scope))
      .returning();
    if (!saved) throw new ChannelError(404, 'Contact not found.');
    if (saved.status !== 'approved' || !saved.aiReplies) {
      await revokeChannelJobs(tx, scope, { contactId: contact.id });
      if (saved.status === 'blocked' || !saved.aiReplies)
        await tx
          .update(inbox)
          .set({ replyRequested: false })
          .where(and(eq(inbox.contactId, contact.id), isNull(inbox.jobId)));
    }

    if (contact.status === 'pending' && saved.status === 'approved') {
      const [first] = await tx
        .select({ id: inbox.id })
        .from(inbox)
        .where(
          and(eq(inbox.contactId, contact.id), eq(inbox.replyRequested, true), isNull(inbox.jobId)),
        )
        .orderBy(asc(inbox.createdAt), asc(inbox.id))
        .limit(1);
      if (first)
        await tx
          .update(inbox)
          .set({ replyRequested: false })
          .where(and(eq(inbox.contactId, contact.id), isNull(inbox.jobId), ne(inbox.id, first.id)));
    }
    return view(saved);
  });
}

export function acceptIncoming(channel: ChannelRow, message: Incoming, lease?: ChannelLease) {
  return db.transaction(async (tx) => {
    const [active] = await tx
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.id, channel.id),
          eq(channels.tenantId, channel.tenantId),
          eq(channels.agentId, channel.agentId),
          eq(channels.generation, channel.generation),
          eq(channels.personal, false),
          eq(channels.desired, true),
          eq(channels.enabled, true),
          lease ? channelFence(lease) : undefined,
        ),
      )
      .for('update');
    if (!active) return;

    const [existing] = await tx
      .select({ id: inbox.id })
      .from(inbox)
      .where(and(eq(inbox.channelId, channel.id), eq(inbox.externalId, message.id)));
    if (existing) return;

    const [contact] = await tx
      .insert(contacts)
      .values({
        tenantId: channel.tenantId,
        agentId: channel.agentId,
        channelId: channel.id,
        chatId: message.address,
        displayName: message.title?.replaceAll('\0', ' '),
        handle: message.handle,
        scope: message.scope,
        status: active.allowAllContacts ? 'approved' : 'pending',
      })
      .onConflictDoUpdate({
        target: [contacts.channelId, contacts.chatId],
        set: {
          ...(message.title ? { displayName: message.title.replaceAll('\0', ' ') } : {}),
          ...(message.handle ? { handle: message.handle } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!contact || contact.status === 'blocked') return;
    const [saved] = await tx
      .insert(inbox)
      .values({
        channelId: channel.id,
        contactId: contact.id,
        externalId: message.id,
        body: message.text.replaceAll('\0', ' '),
        attachment: message.attachment,
        replyRequested: message.addressed && contact.aiReplies,
      })
      .onConflictDoNothing()
      .returning({ id: inbox.id });
    if (
      saved &&
      contact.status === 'approved' &&
      contact.scope === 'group' &&
      !message.addressed &&
      message.text
    )
      await appendGroupContext(tx, contact, active.type, message);
  });
}

async function appendGroupContext(
  tx: JianTransaction,
  contact: ContactRow,
  type: ChannelRow['type'],
  message: Incoming,
) {
  const conversationId = await getOrCreateContactConversation(tx, contact, type);
  const { tenantId, agentId } = contact;
  await lockConversation(tx, { tenantId, agentId, conversationId });
  const [last] = await tx
    .select({ sequence: max(conversationMessages.sequence) })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.tenantId, tenantId),
        eq(conversationMessages.conversationId, conversationId),
      ),
    );
  const author = message.sender?.replaceAll('\0', ' ');
  await tx.insert(conversationMessages).values({
    id: randomUUID(),
    tenantId,
    conversationId,
    sequence: (last?.sequence ?? 0) + 1,
    role: 'user',
    text: author ? `${author}: ${message.text}` : message.text,
    referenceOnly: true,
  });
  await recordGatewayChange(tx, tenantId, {
    resource: 'conversations',
    action: 'updated',
    id: conversationId,
    agentId,
  });
}

/** Call while the contact row is locked; a missing or archived thread is replaced. */
export async function getOrCreateContactConversation(
  tx: JianTransaction,
  contact: ContactRow,
  type: ChannelRow['type'],
) {
  if (contact.conversationId) {
    const [existing] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, contact.conversationId),
          eq(conversations.tenantId, contact.tenantId),
          eq(conversations.agentId, contact.agentId),
          isNull(conversations.archivedAt),
        ),
      );
    if (existing) return existing.id;
  }

  const id = randomUUID();
  await tx.insert(conversations).values({
    id,
    tenantId: contact.tenantId,
    agentId: contact.agentId,
    title: contact.displayName || contact.chatId,
    channel: type,
  });
  await tx.update(contacts).set({ conversationId: id }).where(eq(contacts.id, contact.id));
  await recordGatewayChange(tx, contact.tenantId, {
    resource: 'conversations',
    action: 'created',
    id,
    agentId: contact.agentId,
  });
  return id;
}

export async function queueChannelMessages() {
  await db.transaction(async (tx) => {
    const candidates = await tx
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.status, 'approved'),
          gatewayTenantScope(contacts.tenantId),
          eq(contacts.aiReplies, true),
          sql`exists (select 1 from ${channels} where id = ${contacts.channelId} and enabled and desired)`,
          sql`exists (select 1 from ${inbox} where contact_id = ${contacts.id} and reply_requested and job_id is null)`,
          sql`not exists (select 1 from ${jobs} where kind = 'channel' and tenant_id = ${contacts.tenantId} and subject_id = ${contacts.id} and state in ('queued', 'running'))`,
        ),
      )
      .orderBy(asc(contacts.updatedAt))
      .limit(24)
      .for('update', { skipLocked: true });

    for (const contact of candidates) {
      const [channel] = await tx
        .select({ type: channels.type })
        .from(channels)
        .where(
          and(
            eq(channels.id, contact.channelId),
            eq(channels.enabled, true),
            eq(channels.desired, true),
          ),
        );
      if (!channel) continue;
      const { type } = channel;
      const [next] = await tx
        .select()
        .from(inbox)
        .where(
          and(eq(inbox.contactId, contact.id), eq(inbox.replyRequested, true), isNull(inbox.jobId)),
        )
        .orderBy(asc(inbox.createdAt), asc(inbox.id))
        .limit(1);
      if (!next) continue;
      const conversationId = await getOrCreateContactConversation(tx, contact, type);
      const [settings] = await tx
        .select({
          provider: conversations.channelProvider,
          accountId: conversations.channelAccountId,
          modelId: conversations.channelModelId,
          reasoningEffort: conversations.channelEffort,
          fast: conversations.channelFast,
        })
        .from(conversations)
        .where(
          and(eq(conversations.tenantId, contact.tenantId), eq(conversations.id, conversationId)),
        );
      const jobId = randomUUID();
      const otherIdentities = contact.personId
        ? await tx
            .select({
              name: contacts.displayName,
              address: contacts.chatId,
              type: channels.type,
            })
            .from(contacts)
            .innerJoin(channels, eq(channels.id, contacts.channelId))
            .where(
              and(
                byAgent(contact),
                eq(contacts.personId, contact.personId),
                ne(contacts.id, contact.id),
              ),
            )
        : [];
      const recentGroup =
        contact.scope === 'group'
          ? await tx
              .select({ body: inbox.body })
              .from(inbox)
              .where(and(eq(inbox.contactId, contact.id), eq(inbox.replyRequested, false)))
              .orderBy(desc(inbox.createdAt))
              .limit(12)
          : [];
      const context = {
        channel: type,
        contact: contact.displayName ?? contact.chatId,
        owner: contact.owner,
        linkedContacts: otherIdentities,
        recentGroup: recentGroup.reverse(),
      };
      await tx.insert(jobs).values({
        id: jobId,
        tenantId: contact.tenantId,
        agentId: contact.agentId,
        kind: 'channel',
        subjectId: contact.id,
        conversationId,
        dueAt: next.createdAt,
        prompt: next.body || 'Review the attached media.',
        referenceContext: `Channel context: ${JSON.stringify(context)}`.slice(0, 16_000),
        ...settings,
      });
      await tx
        .update(inbox)
        .set({ jobId })
        .where(and(eq(inbox.id, next.id), isNull(inbox.jobId)));
    }
  });
}
