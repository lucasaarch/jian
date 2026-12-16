/**
 * Query the passive history of the local owner's linked account. Decode only
 * the bounded rows needed for a search or page. The linked account is checked
 * again when a tool executes, so turning it off revokes access during a turn.
 */
import { and, desc, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '#gateway/config.js';
import { db } from '#gateway/database/default.js';
import { ChannelError } from '#gateway/features/channels/protocol.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import type { ChannelRow } from '#gateway/features/transports/connections.js';
import {
  personalChats as chats,
  conversations,
  personalMessages as messages,
} from '#gateway/schema.js';
import { pairedPersonalAccount } from './account.js';
import { openPersonalMessage } from './history.js';

export const personalChatId = z
  .string()
  .max(100)
  .regex(/^\d+(?:-\d+)?@(s\.whatsapp\.net|g\.us|lid)$/);
const time = { since: z.iso.datetime().nullish(), until: z.iso.datetime().nullish() };
export const personalSearch = z.strictObject({
  ...time,
  query: z.string().trim().max(200).nullish(),
  chatId: personalChatId.nullish(),
  kind: z.enum(['direct', 'group']).nullish(),
  unreadOnly: z.boolean().nullish(),
  archived: z.boolean().nullish(),
});
export const personalRead = z.strictObject({
  ...time,
  chatId: personalChatId,
  unreadOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(25).default(12),
  before: z.object({ at: z.iso.datetime(), id: z.string().max(200) }).optional(),
});
type Search = z.infer<typeof personalSearch>;

export async function linkedPersonalAccount(scope: ConversationScope) {
  if (scope.tenantId !== 'local' || config.TENANCY_MODE !== 'local') return;
  const [thread] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.tenantId, scope.tenantId),
        eq(conversations.agentId, scope.agentId),
        eq(conversations.id, scope.conversationId),
        sql`${conversations.channel} is null`,
      ),
    );
  if (!thread) return;
  return pairedPersonalAccount(scope);
}

function dates(filter: Pick<Search, 'since' | 'until'>) {
  if (filter.since && filter.until && Date.parse(filter.since) >= Date.parse(filter.until))
    throw new ChannelError(400, 'The starting date must precede the ending date.');
  return [
    filter.since ? gte(messages.occurredAt, new Date(filter.since)) : undefined,
    filter.until ? lt(messages.occurredAt, new Date(filter.until)) : undefined,
  ];
}

export async function searchPersonal(channel: ChannelRow, filter: Search) {
  const bounds = dates(filter);
  const states = await db
    .select()
    .from(chats)
    .where(
      and(
        eq(chats.channelId, channel.id),
        filter.chatId ? eq(chats.chatId, filter.chatId) : undefined,
        filter.kind ? sql`(${chats.chatId} like '%@g.us') = ${filter.kind === 'group'}` : undefined,
        filter.unreadOnly ? ne(chats.unread, 0) : undefined,
        filter.archived == null ? undefined : eq(chats.archived, filter.archived),
      ),
    )
    .orderBy(desc(chats.updatedAt))
    .limit(500);
  const byChat = new Map(states.map((state) => [state.chatId, state]));
  const restricted = filter.unreadOnly || filter.archived != null;
  const rows =
    restricted && !states.length
      ? []
      : await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.channelId, channel.id),
              filter.chatId ? eq(messages.chatId, filter.chatId) : undefined,
              filter.kind
                ? sql`(${messages.chatId} like '%@g.us') = ${filter.kind === 'group'}`
                : undefined,
              restricted ? inArray(messages.chatId, [...byChat.keys()]) : undefined,
              ...bounds,
            ),
          )
          .orderBy(desc(messages.occurredAt), desc(messages.providerId))
          .limit(500);

  const query = filter.query?.toLowerCase() ?? '';
  const result = new Map<string, { preview?: string; time?: string; matched: boolean }>();
  for (const row of rows) {
    const content = await openPersonalMessage(channel, row);
    const record = result.get(row.chatId) ?? {
      preview: content.text.slice(0, 240) || (content.attachment ? '[Attachment]' : ''),
      time: row.occurredAt.toISOString(),
      matched: false,
    };
    record.matched ||= [
      content.text,
      content.quote?.text,
      row.chatId,
      byChat.get(row.chatId)?.name,
    ].some((value) => value?.toLowerCase().includes(query));
    result.set(row.chatId, record);
  }
  if (!filter.since && !filter.until) {
    for (const { chatId, name } of states) {
      if (!result.has(chatId))
        result.set(chatId, {
          matched: [chatId, name].some((value) => value?.toLowerCase().includes(query)),
        });
    }
  }
  const conversations = [...result]
    .filter(([, record]) => record.matched)
    .slice(0, 20)
    .map(([chatId, record]) => {
      const state = byChat.get(chatId);
      const unread = state?.unread ?? null;
      return {
        chatId,
        name: state?.name ?? undefined,
        preview: record.preview,
        lastMessageAt: record.time,
        unread: unread === null ? null : unread !== 0,
        unreadCount: unread === -1 ? null : unread,
        archived: state?.archived ?? null,
      };
    });
  const filtersApplied = Object.entries(filter)
    .filter(([, value]) => value != null && value !== '' && value !== false)
    .map(([key]) => key);
  const base = { conversations, recentMessagesSearched: rows.length, filtersApplied };
  if (conversations.length) return base;

  const [saved] = await db
    .select({ id: messages.providerId })
    .from(messages)
    .where(eq(messages.channelId, channel.id))
    .limit(1);
  const [metadata] = await db
    .select({ id: chats.chatId })
    .from(chats)
    .where(eq(chats.channelId, channel.id))
    .limit(1);
  return {
    ...base,
    connectionStatus: channel.connection,
    result:
      !saved && !metadata
        ? 'no_synced_history'
        : filtersApplied.length
          ? 'no_matching_conversations'
          : 'no_conversations_in_window',
  };
}

export async function readPersonal(channel: ChannelRow, input: z.infer<typeof personalRead>) {
  const { chatId, limit, before } = input;
  const bounds = dates(input);
  const [chat] = await db
    .select()
    .from(chats)
    .where(and(eq(chats.channelId, channel.id), eq(chats.chatId, chatId)));
  const unreadCount = chat?.unread ?? null;
  if (input.unreadOnly && unreadCount === 0)
    return { chatId, messages: [], unread: false, unreadCount };
  const onlyUnread = input.unreadOnly && unreadCount !== null && unreadCount > 0;
  const count = onlyUnread ? Math.min(unreadCount, limit) : limit;
  const end = before ? new Date(before.at) : undefined;
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channel.id),
        eq(messages.chatId, chatId),
        before && end
          ? or(
              lt(messages.occurredAt, end),
              and(eq(messages.occurredAt, end), lt(messages.providerId, before.id)),
            )
          : undefined,
        onlyUnread ? eq(messages.fromMe, false) : undefined,
        ...bounds,
      ),
    )
    .orderBy(desc(messages.occurredAt), desc(messages.providerId))
    .limit(count + 1);
  const page = rows.slice(0, count);
  const oldest = page.at(-1);
  return {
    chatId,
    name: chat?.name ?? undefined,
    unread: unreadCount === null ? null : unreadCount !== 0,
    unreadCount: unreadCount === -1 ? null : unreadCount,
    messages: await Promise.all(
      page.reverse().map(async (row) => {
        const content = await openPersonalMessage(channel, row);
        return {
          messageId: row.providerId,
          text: content.text,
          at: row.occurredAt.toISOString(),
          fromMe: row.fromMe,
          participant: content.participant,
          quote: content.quote,
          hasAttachment: Boolean(content.attachment),
        };
      }),
    ),
    nextBefore:
      !onlyUnread && rows.length > count && oldest
        ? { at: oldest.occurredAt.toISOString(), id: oldest.providerId }
        : null,
  };
}

export async function findPersonalMessage(channel: ChannelRow, chatId: string, id?: string) {
  const [row] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channel.id),
        eq(messages.chatId, chatId),
        id ? eq(messages.providerId, id) : undefined,
      ),
    )
    .orderBy(desc(messages.occurredAt), desc(messages.providerId))
    .limit(1);
  return row;
}

export async function knownPersonalChat(channel: ChannelRow, chatId: string) {
  const [record] = await db
    .select({ id: chats.chatId })
    .from(chats)
    .where(and(eq(chats.channelId, channel.id), eq(chats.chatId, chatId)));
  return Boolean(record ?? (await findPersonalMessage(channel, chatId)));
}
