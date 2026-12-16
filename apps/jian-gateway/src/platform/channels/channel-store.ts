import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, getTableColumns, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  type AgentScope,
  type Channel,
  type ChannelConnection,
  ChannelError,
  type ChannelPatch,
  type ChannelScope,
  type ChannelType,
  type Contact,
  type ContactPatch,
  type Incoming,
  incomingSchema,
} from '#gateway/core/channels/channel.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import {
  agents,
  channelAuth,
  channelConnections,
  channelInbox,
  channels,
  contacts,
  emailBindings,
  personalWhatsAppChats,
  personalWhatsAppMessages,
  personalWhatsAppNames,
  secrets,
} from '#gateway/platform/database/schema.js';
import type { CipherEnvelope, MasterKeyring } from '#gateway/platform/security/master-keyring.js';
import type { ChannelCredentials } from './web-transports.js';

export type ChannelRow = typeof channels.$inferSelect;
export type ContactRow = typeof contacts.$inferSelect;
const channelTypes = ['api', 'telegram', 'whatsapp', 'email'] as const;

export const hashChannelToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const stableId = (...values: string[]) => {
  const hash = hashChannelToken(JSON.stringify(values));
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

const secretName = (channelId: string) => `channel:${channelId}`;
export const agentScope = (
  columns:
    | { tenantId: typeof channels.tenantId; profileId: typeof channels.profileId }
    | Pick<typeof contacts, 'tenantId' | 'profileId'>,
  scope: AgentScope,
) => and(eq(columns.tenantId, scope.tenantId), eq(columns.profileId, scope.agentId));
export const scopedChannel = (scope: ChannelScope, personal = false) =>
  and(
    agentScope(channels, scope),
    eq(channels.personal, personal),
    eq(channels.id, scope.channelId),
    isNull(channels.revokedAt),
    inArray(channels.type, channelTypes),
  );
export const channelScope = (row: ChannelRow): ChannelScope => ({
  tenantId: row.tenantId,
  agentId: row.profileId,
  channelId: row.id,
});

export function publicChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    type: row.type,
    address: row.address,
    handle: row.handle,
    enabled: row.enabled,
    allowAllContacts: row.allowAllContacts,
    createdAt: row.createdAt.toISOString(),
    webhookPath: row.type === 'whatsapp' ? null : `/hooks/${row.type}/${row.id}`,
  };
}
const { avatar: _avatar, ...contactColumns } = getTableColumns(contacts);
export function publicContact(row: Omit<ContactRow, 'avatar'>): Contact {
  return {
    id: row.id,
    channelId: row.channelId,
    personId: row.personId,
    isOwner: row.isOwner,
    scope: row.scope,
    address: row.chatId,
    title: row.title,
    status: row.status,
    aiEnabled: row.aiEnabled,
    conversationId: row.sessionId,
    createdAt: row.createdAt.toISOString(),
  };
}
export type ChannelTransaction = Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0];

export class ChannelStore {
  readonly db: LegacyJianDatabase;

  constructor(
    { database }: { database: { db: LegacyJianDatabase } },
    private readonly keyring: MasterKeyring,
  ) {
    this.db = database.db;
  }

  async list(scope: AgentScope): Promise<Channel[]> {
    const [agent] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)));
    if (!agent) throw new ChannelError(404, 'Agent not found.');
    return (
      await this.db
        .select()
        .from(channels)
        .where(
          and(
            agentScope(channels, scope),
            eq(channels.personal, false),
            isNull(channels.revokedAt),
            inArray(channels.type, channelTypes),
          ),
        )
        .orderBy(channels.type)
    ).map(publicChannel);
  }

  async find(scope: ChannelScope, personal = false): Promise<ChannelRow> {
    const [row] = await this.db.select().from(channels).where(scopedChannel(scope, personal));
    if (!row) throw new ChannelError(404, 'Channel not found.');
    return row;
  }

  async ingress(id: string, type: ChannelType): Promise<ChannelRow | undefined> {
    const [row] = await this.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.id, id),
          eq(channels.type, type),
          eq(channels.enabled, true),
          isNull(channels.revokedAt),
        ),
      );
    return row;
  }

  async apiToken(token: string): Promise<ChannelRow | undefined> {
    const [row] = await this.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.webhookTokenHash, hashChannelToken(token)),
          eq(channels.enabled, true),
          eq(channels.type, 'api'),
          isNull(channels.revokedAt),
        ),
      );
    return row;
  }

  async create(
    scope: ChannelScope,
    type: ChannelType,
    hash: string,
    identity?: { address: string; handle: string | null },
    credential?: ChannelCredentials,
    personal = false,
  ): Promise<ChannelRow> {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)))
        .for('key share');
      if (!agent) throw new ChannelError(404, 'Agent not found.');
      if (type === 'telegram' && identity) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`telegram-account:${identity.address}`}, 0))`,
        );
        const [connected] = await tx
          .select({ id: channels.id })
          .from(channels)
          .where(
            and(
              eq(channels.type, 'telegram'),
              eq(channels.address, identity.address),
              isNull(channels.revokedAt),
            ),
          );
        if (connected) throw new ChannelError(409, 'This Telegram account is already connected.');
      }
      const [row] = await tx
        .insert(channels)
        .values({
          id: scope.channelId,
          tenantId: scope.tenantId,
          profileId: scope.agentId,
          type,
          personal,
          webhookTokenHash: hash,
          ...identity,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new ChannelError(409, 'This agent already has that channel.');
      if (type === 'email' && identity) {
        const [binding] = await tx
          .insert(emailBindings)
          .values({
            channelId: row.id,
            tenantId: row.tenantId,
            address: identity.address,
          })
          .onConflictDoNothing()
          .returning({ id: emailBindings.channelId });
        if (!binding) throw new ChannelError(409, 'This email address is already connected.');
      }
      if (credential)
        await tx.insert(secrets).values({
          tenantId: scope.tenantId,
          profileId: scope.agentId,
          name: secretName(row.id),
          envelope: this.keyring.encryptCredential(
            scope.tenantId,
            secretName(row.id),
            JSON.stringify(credential),
          ),
        });
      if (type === 'whatsapp')
        await tx.insert(channelConnections).values({
          tenantId: scope.tenantId,
          profileId: scope.agentId,
          channelId: row.id,
          desired: true,
          generation: 1,
          status: 'connecting',
        });
      return row;
    });
  }

  async credentials(row: ChannelRow): Promise<ChannelCredentials | undefined> {
    const scope = channelScope(row);
    const [secret] = await this.db
      .select({ envelope: secrets.envelope })
      .from(secrets)
      .where(
        and(
          eq(secrets.tenantId, scope.tenantId),
          eq(secrets.profileId, scope.agentId),
          eq(secrets.name, secretName(row.id)),
        ),
      );
    if (!secret) return undefined;
    const credential = JSON.parse(
      this.keyring
        .decryptCredential(row.tenantId, secretName(row.id), secret.envelope as CipherEnvelope)
        .toString('utf8'),
    ) as ChannelCredentials;
    return credential.type === row.type ? credential : undefined;
  }

  async patch(scope: ChannelScope, patch: ChannelPatch): Promise<Channel> {
    if (Object.keys(patch).length === 0) return publicChannel(await this.find(scope));
    const [row] = await this.db.update(channels).set(patch).where(scopedChannel(scope)).returning();
    if (!row) throw new ChannelError(404, 'Channel not found.');
    return publicChannel(row);
  }

  async revoke(scope: ChannelScope, personal = false): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockIdentities(tx, scope);
      const [row] = await tx
        .update(channels)
        .set({ enabled: false, revokedAt: new Date() })
        .where(scopedChannel(scope, personal))
        .returning({ id: channels.id });
      if (!row) throw new ChannelError(404, 'Channel not found.');
      const linked = tx
        .select({ personId: contacts.personId })
        .from(contacts)
        .where(and(agentScope(contacts, scope), eq(contacts.channelId, row.id)));
      await tx
        .update(contacts)
        .set({ personId: null })
        .where(and(agentScope(contacts, scope), inArray(contacts.personId, linked)));
      await tx
        .delete(emailBindings)
        .where(
          and(eq(emailBindings.tenantId, scope.tenantId), eq(emailBindings.channelId, row.id)),
        );
      await tx
        .delete(secrets)
        .where(
          and(
            eq(secrets.tenantId, scope.tenantId),
            eq(secrets.profileId, scope.agentId),
            eq(secrets.name, secretName(row.id)),
          ),
        );
      await tx
        .delete(channelConnections)
        .where(
          and(
            eq(channelConnections.tenantId, scope.tenantId),
            eq(channelConnections.profileId, scope.agentId),
            eq(channelConnections.channelId, row.id),
          ),
        );
      await tx
        .delete(channelAuth)
        .where(
          and(
            eq(channelAuth.tenantId, scope.tenantId),
            eq(channelAuth.profileId, scope.agentId),
            eq(channelAuth.channelId, row.id),
          ),
        );
      if (personal) {
        await tx
          .delete(personalWhatsAppChats)
          .where(
            and(
              eq(personalWhatsAppChats.tenantId, scope.tenantId),
              eq(personalWhatsAppChats.channelId, row.id),
            ),
          );
        await tx
          .delete(personalWhatsAppNames)
          .where(
            and(
              eq(personalWhatsAppNames.tenantId, scope.tenantId),
              eq(personalWhatsAppNames.channelId, row.id),
            ),
          );
        await tx
          .delete(personalWhatsAppMessages)
          .where(
            and(
              eq(personalWhatsAppMessages.tenantId, scope.tenantId),
              eq(personalWhatsAppMessages.channelId, row.id),
            ),
          );
      }
    });
  }

  async listContacts(scope: AgentScope): Promise<Contact[]> {
    const ownedChannels = await this.list(scope);
    if (!ownedChannels.length) return [];
    return (
      await this.db
        .select(contactColumns)
        .from(contacts)
        .where(
          and(
            agentScope(contacts, scope),
            inArray(
              contacts.channelId,
              ownedChannels.map(({ id }) => id),
            ),
          ),
        )
        .orderBy(
          sql`case ${contacts.status} when 'pending' then 0 when 'approved' then 1 else 2 end`,
          desc(contacts.updatedAt),
        )
        .limit(1000)
    ).map(publicContact);
  }

  async contactAvatar(scope: AgentScope, id: string) {
    const [row] = await this.db
      .select({
        avatar: contacts.avatar,
        checked: contacts.avatarCheckedAt,
        enabled: channels.enabled,
        status: contacts.status,
      })
      .from(contacts)
      .innerJoin(channels, eq(channels.id, contacts.channelId))
      .where(
        and(
          agentScope(contacts, scope),
          agentScope(channels, scope),
          isNull(channels.revokedAt),
          inArray(channels.type, ['whatsapp', 'telegram']),
          eq(contacts.id, id),
        ),
      );
    if (!row) throw new ChannelError(404, 'Contact not found.');
    const avatar = row.avatar?.startsWith('data:image/jpeg;base64,') ? row.avatar : null;
    return {
      avatar,
      pending:
        !avatar &&
        row.enabled &&
        row.status !== 'blocked' &&
        (!row.checked || row.checked.getTime() > Date.now() - 15000),
    };
  }

  // A link affects two rows. Serialize changes and channel removal for this agent only.
  private async lockIdentities(tx: ChannelTransaction, scope: AgentScope) {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)))
      .for('update');
    if (!agent) throw new ChannelError(404, 'Agent not found.');
  }

  private async linkContact(
    scope: AgentScope,
    id: string,
    otherId: string | null,
  ): Promise<Contact> {
    if (id === otherId) throw new ChannelError(400, 'Choose another contact.');
    return this.db.transaction(async (tx) => {
      await this.lockIdentities(tx, scope);
      const ids = otherId ? [id, otherId] : [id];
      const rows = await tx
        .select({
          id: contacts.id,
          type: channels.type,
          personId: contacts.personId,
          scope: contacts.scope,
        })
        .from(contacts)
        .innerJoin(channels, eq(channels.id, contacts.channelId))
        .where(
          and(
            agentScope(contacts, scope),
            agentScope(channels, scope),
            isNull(channels.revokedAt),
            inArray(channels.type, ['whatsapp', 'telegram']),
            inArray(contacts.id, ids),
          ),
        )
        .orderBy(contacts.id)
        .for('update', { of: contacts });
      const [first, second] = rows;
      if (!first || rows.length !== ids.length) throw new ChannelError(404, 'Contact not found.');
      if (rows.some((row) => row.scope !== 'direct') || first.type === second?.type)
        throw new ChannelError(400, 'Choose a direct contact on the other channel.');
      if (otherId && rows.some((row) => row.personId))
        throw new ChannelError(409, 'Unlink the existing contact first.');
      if (!otherId && !first.personId)
        throw new ChannelError(409, 'This contact is already unlinked.');
      const updated = await tx
        .update(contacts)
        .set({ personId: otherId ? randomUUID() : null })
        .where(
          and(
            agentScope(contacts, scope),
            !otherId && first.personId
              ? eq(contacts.personId, first.personId)
              : inArray(contacts.id, ids),
          ),
        )
        .returning(contactColumns);
      const current = updated.find((row) => row.id === id);
      if (!current) throw new ChannelError(404, 'Contact not found.');
      return publicContact(current);
    });
  }

  async patchContact(scope: AgentScope, id: string, patch: ContactPatch): Promise<Contact> {
    const { linkTo, ...changes } = patch;
    if (linkTo !== undefined) {
      if (Object.keys(changes).length)
        throw new ChannelError(400, 'Change contact links separately.');
      return this.linkContact(scope, id, linkTo);
    }
    return this.db.transaction(async (tx) => {
      const where = and(agentScope(contacts, scope), eq(contacts.id, id));
      const [contact] = await tx.select().from(contacts).where(where).for('update');
      if (!contact) throw new ChannelError(404, 'Contact not found.');
      const [channel] = await tx
        .select({ id: channels.id, type: channels.type })
        .from(channels)
        .where(scopedChannel({ ...scope, channelId: contact.channelId }));
      if (!channel) throw new ChannelError(404, 'Contact not found.');
      if (
        changes.isOwner &&
        (contact.scope !== 'direct' ||
          (changes.status ?? contact.status) !== 'approved' ||
          !['whatsapp', 'telegram'].includes(channel.type))
      )
        throw new ChannelError(400, 'Only approved direct contacts can be marked as owner.');
      const next = {
        ...changes,
        ...(changes.status && changes.status !== 'approved' ? { isOwner: false } : {}),
        ...(patch.status === 'blocked'
          ? { heldMessageId: null, heldMessage: null, heldChannelMessage: null }
          : {}),
        updatedAt: new Date(),
      };
      const [updated] = await tx.update(contacts).set(next).where(where).returning();
      if (!updated) throw new ChannelError(404, 'Contact not found.');
      if (patch.status === 'blocked')
        await tx
          .update(channelInbox)
          .set({
            status: 'discarded',
            message: sql`${channelInbox.message} - 'media' - 'attachment'`,
          })
          .where(
            and(
              eq(channelInbox.tenantId, scope.tenantId),
              eq(channelInbox.profileId, scope.agentId),
              eq(channelInbox.channelId, contact.channelId),
              eq(channelInbox.status, 'pending'),
              sql`${channelInbox.message}->>'contactId' = ${contact.id}`,
            ),
          );
      return publicContact(updated);
    });
  }

  async contact(
    channel: ChannelRow,
    incoming: Pick<Incoming, 'scope' | 'address' | 'actor' | 'title'>,
    tx: ChannelTransaction,
    autoApprove = channel.allowAllContacts,
  ): Promise<ContactRow> {
    const actor = incoming.scope === 'group' ? incoming.address : incoming.actor;
    const where = and(
      agentScope(contacts, channelScope(channel)),
      eq(contacts.channelId, channel.id),
      eq(contacts.chatId, incoming.address),
      eq(contacts.actorId, actor),
    );
    const [inserted] = await tx
      .insert(contacts)
      .values({
        id: randomUUID(),
        tenantId: channel.tenantId,
        profileId: channel.profileId,
        channelId: channel.id,
        chatId: incoming.address,
        actorId: actor,
        title: incoming.title,
        scope: incoming.scope,
        status: autoApprove ? 'approved' : 'pending',
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) return inserted;
    const [row] = await tx.select().from(contacts).where(where).for('update');
    if (!row) throw new ChannelError(409, 'Contact identity is already in use.');
    return row;
  }

  async accept(
    row: ChannelRow,
    input: unknown,
    pairing?: { generation: number; owner: string },
  ): Promise<void> {
    const incoming = incomingSchema.parse(input);
    const generation = pairing?.generation ?? 0;
    await this.db.transaction(async (tx) => {
      const [channel] = await tx
        .select()
        .from(channels)
        .where(and(scopedChannel(channelScope(row)), eq(channels.enabled, true)))
        .for('key share');
      if (!channel) return;
      if (pairing) {
        const [active] = await tx
          .select({ generation: channelConnections.generation })
          .from(channelConnections)
          .where(
            and(
              eq(channelConnections.channelId, row.id),
              eq(channelConnections.tenantId, row.tenantId),
              eq(channelConnections.desired, true),
              eq(channelConnections.generation, generation),
              eq(channelConnections.owner, pairing.owner),
              gt(channelConnections.leaseUntil, Date.now()),
            ),
          );
        if (!active) return;
      }
      const contact = await this.contact(channel, incoming, tx);
      const id = stableId(channel.id, incoming.id);
      const allowed = incoming.addressed && contact.aiEnabled && contact.status !== 'blocked';
      const held = contact.status === 'pending';
      const keep = allowed && (!held || !contact.heldMessageId);
      const [inserted] = await tx
        .insert(channelInbox)
        .values({
          id,
          tenantId: row.tenantId,
          profileId: row.profileId,
          channelId: row.id,
          generation,
          message: { ...incoming, media: keep ? incoming.media : undefined, contactId: contact.id },
          status: keep ? 'pending' : 'discarded',
        })
        .onConflictDoNothing()
        .returning({ id: channelInbox.id });
      if (inserted && keep && held) {
        await tx
          .update(contacts)
          .set({ heldMessageId: id })
          .where(and(eq(contacts.id, contact.id), eq(contacts.tenantId, row.tenantId)));
      }
    });
  }

  encryptPairingCode(row: ChannelRow, generation: number, qr: string): CipherEnvelope {
    return this.keyring.encryptCredential(
      row.tenantId,
      `channel:${row.id}:pairing:${generation}`,
      qr,
    );
  }

  async connection(scope: ChannelScope, personal = false): Promise<ChannelConnection> {
    const row = await this.find(scope, personal);
    if (row.type !== 'whatsapp') throw new ChannelError(404, 'Linked device not found.');
    const [state] = await this.db
      .select()
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.channelId, row.id),
          eq(channelConnections.tenantId, scope.tenantId),
        ),
      );
    if (!state) throw new ChannelError(404, 'Linked device not found.');
    const qr =
      state.qr && (state.qrExpiresAt ?? 0) > Date.now()
        ? this.keyring
            .decryptCredential(
              row.tenantId,
              `channel:${row.id}:pairing:${state.generation}`,
              state.qr as CipherEnvelope,
            )
            .toString('utf8')
        : null;
    return {
      status: state.status === 'qr' && !qr ? 'connecting' : state.status,
      accountId: state.accountId,
      qr,
      error: state.error,
      retrying: state.desired && state.status === 'error',
    };
  }

  async setConnection(
    scope: ChannelScope,
    desired: boolean,
    personal = false,
  ): Promise<ChannelConnection> {
    const channel = await this.find(scope, personal);
    if (channel.type !== 'whatsapp') throw new ChannelError(404, 'Linked device not found.');
    const where = and(
      eq(channelConnections.tenantId, scope.tenantId),
      eq(channelConnections.profileId, scope.agentId),
      eq(channelConnections.channelId, scope.channelId),
    );
    await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(channelConnections).where(where).for('update');
      if (!current) throw new ChannelError(404, 'Linked device not found.');
      if (desired && current.desired && current.status === 'connected') return;
      await tx
        .update(channelConnections)
        .set({
          desired,
          generation: sql`${channelConnections.generation} + 1`,
          owner: null,
          leaseUntil: null,
          status: desired ? 'connecting' : 'disconnected',
          accountId: null,
          error: null,
          retryAt: null,
          qr: null,
          qrExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(where);
      if (!desired)
        await tx
          .delete(channelAuth)
          .where(
            and(
              eq(channelAuth.tenantId, scope.tenantId),
              eq(channelAuth.profileId, scope.agentId),
              eq(channelAuth.channelId, scope.channelId),
            ),
          );
    });
    return this.connection(scope, personal);
  }
}
