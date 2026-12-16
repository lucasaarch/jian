import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { channels, contacts } from '#gateway/platform/database/schema.js';
import { agentScope, type ChannelStore, channelScope } from './channel-store.js';
import type { WebChannelTransports } from './web-transports.js';
import type { WhatsAppChannels } from './whatsapp.js';

const day = 24 * 60 * 60 * 1000;
const retryDelay = 15 * 60 * 1000;

export async function refreshContactAvatars(
  store: ChannelStore,
  whatsapp: WhatsAppChannels,
  web: WebChannelTransports,
  signal: AbortSignal,
) {
  const stale = or(
    isNull(contacts.avatarCheckedAt),
    lt(contacts.avatarCheckedAt, new Date(Date.now() - day)),
  );
  const available = and(
    eq(channels.enabled, true),
    isNull(channels.revokedAt),
    or(
      eq(channels.type, 'telegram'),
      and(eq(channels.type, 'whatsapp'), inArray(channels.id, whatsapp.connectedIds())),
    ),
  );
  const batch = await store.db
    .select({
      channel: channels,
      id: contacts.id,
      chatId: contacts.chatId,
      actorId: contacts.actorId,
      scope: contacts.scope,
    })
    .from(contacts)
    .innerJoin(
      channels,
      and(
        eq(channels.id, contacts.channelId),
        eq(channels.profileId, contacts.profileId),
        eq(channels.tenantId, contacts.tenantId),
      ),
    )
    .where(and(available, ne(contacts.status, 'blocked'), stale))
    .orderBy(sql`${contacts.avatarCheckedAt} nulls first`, contacts.id)
    .limit(4);
  await Promise.all(
    batch.map(async ({ channel, id, chatId, actorId, scope }) => {
      if (signal.aborted) return;
      const where = and(
        agentScope(contacts, channelScope(channel)),
        eq(contacts.channelId, channel.id),
        eq(contacts.id, id),
        ne(contacts.status, 'blocked'),
      );
      // Claim before going to the provider so other replicas skip this contact.
      const checked = new Date();
      const [claimed] = await store.db
        .update(contacts)
        .set({ avatarCheckedAt: checked })
        .where(and(where, stale))
        .returning({ id: contacts.id });
      if (!claimed) return;
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
      let next: { avatar: string | null } | { avatarCheckedAt: Date };
      try {
        let url: string | undefined;
        if (channel.type === 'whatsapp') {
          url = await whatsapp.photoUrl(channel.id, chatId);
          if (url) {
            const target = new URL(url);
            if (
              target.protocol !== 'https:' ||
              target.username ||
              target.password ||
              target.port ||
              !['.whatsapp.net', '.whatsapp.com', '.fbcdn.net'].some((domain) =>
                target.hostname.endsWith(domain),
              )
            )
              throw new Error('Invalid photo origin.');
          }
        } else {
          const auth = await store.credentials(channel);
          if (auth?.type !== 'telegram') throw new Error('Missing Telegram credentials.');
          url = await web.telegramPhotoUrl(
            auth.botToken,
            chatId,
            actorId,
            scope === 'group',
            timeout,
          );
        }
        next = { avatar: url ? await web.preview(url, timeout) : null };
      } catch {
        // Keep the previous picture on transient failures. Provider URLs can contain credentials.
        next = { avatarCheckedAt: new Date(Date.now() - day + retryDelay) };
      }
      await store.db
        .update(contacts)
        .set(next)
        .where(and(where, eq(contacts.avatarCheckedAt, checked)));
    }),
  );
}
