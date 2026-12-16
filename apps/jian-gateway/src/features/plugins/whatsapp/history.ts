/**
 * Archive history for the owner-linked account without creating contacts or
 * jobs. Provider snapshots and live messages share the same receipt keys.
 * Only the current socket lease can import or rename a chat.
 */
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { credentials } from '#gateway/credentials.js';
import { db, type JianTransaction } from '#gateway/database/default.js';
import {
  type ChannelLease,
  type ChannelRow,
  channelFence,
  secretScope,
} from '#gateway/features/transports/connections.js';
import {
  personalChats as chats,
  communicationConnections,
  personalMessages as messages,
} from '#gateway/schema.js';

export const personalContent = z.object({
  text: z.string(),
  participant: z.string().optional(),
  quote: z.object({ id: z.string().optional(), text: z.string().optional() }).optional(),
  attachment: z.base64().optional(),
});

type PersonalContent = z.infer<typeof personalContent>;
type Entry = PersonalContent & { chatId: string; id: string; at: Date; fromMe: boolean };
type ChatUpdate = {
  chatId: string;
  name?: string;
  priority?: number;
  unread?: number;
  incremental?: boolean;
  archived?: boolean;
};

function messageScope(channel: ChannelRow, chat: string, id: string) {
  return secretScope(channel, `history:${chat}:${id}`);
}

export async function openPersonalMessage(channel: ChannelRow, row: typeof messages.$inferSelect) {
  return personalContent.parse(
    JSON.parse(
      await credentials.open(messageScope(channel, row.chatId, row.providerId), row.content),
    ),
  );
}

async function ownsPersonal(tx: JianTransaction, channel: ChannelLease) {
  if (!channel.personal) return false;
  const [owned] = await tx
    .select({ id: communicationConnections.id })
    .from(communicationConnections)
    .where(and(channelFence(channel), eq(communicationConnections.personal, true)))
    .for('update');
  return Boolean(owned);
}

export async function savePersonalMessages(channel: ChannelLease, entries: Entry[]) {
  for (let offset = 0; offset < entries.length; offset += 64) {
    const batch = await Promise.all(
      entries.slice(offset, offset + 64).map(async (entry) => ({
        channelId: channel.id,
        chatId: entry.chatId,
        providerId: entry.id,
        occurredAt: entry.at,
        fromMe: entry.fromMe,
        content: await credentials.seal(
          messageScope(channel, entry.chatId, entry.id),
          JSON.stringify({
            text: entry.text,
            participant: entry.participant,
            quote: entry.quote,
            attachment: entry.attachment,
          }),
        ),
      })),
    );
    await db.transaction(async (tx) => {
      if (!(await ownsPersonal(tx, channel))) return;
      await tx.insert(messages).values(batch).onConflictDoNothing();
    });
  }
}

export async function savePersonalChats(channel: ChannelLease, entries: ChatUpdate[]) {
  for (let offset = 0; offset < entries.length; offset += 64) {
    await db.transaction(async (tx) => {
      if (!(await ownsPersonal(tx, channel))) return;
      for (const entry of entries.slice(offset, offset + 64)) {
        const name = entry.name?.replaceAll('\0', ' ').slice(0, 200);
        const priority = entry.priority ?? 0;
        const unread = entry.unread === undefined ? undefined : Math.max(-1, entry.unread);
        await tx
          .insert(chats)
          .values({
            channelId: channel.id,
            chatId: entry.chatId,
            name,
            namePriority: priority,
            archived: entry.archived,
            unread,
          })
          .onConflictDoUpdate({
            target: [chats.channelId, chats.chatId],
            set: {
              ...(name
                ? {
                    name: sql`case when ${chats.namePriority} <= ${priority} then ${name} else ${chats.name} end`,
                    namePriority: sql`greatest(${chats.namePriority}, ${priority})`,
                  }
                : {}),
              ...(unread === undefined
                ? {}
                : {
                    unread: entry.incremental
                      ? sql`coalesce(${chats.unread}, 0) + ${unread}`
                      : unread,
                  }),
              ...(entry.archived === undefined ? {} : { archived: entry.archived }),
              updatedAt: new Date(),
            },
          });
      }
    });
  }
}
