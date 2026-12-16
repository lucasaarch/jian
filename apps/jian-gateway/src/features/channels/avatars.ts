/** Cache small profile photos without issuing duplicate requests across replicas. */
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '#gateway/database/default.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import type { ChannelRow } from '#gateway/features/transports/connections.js';
import { telegramPhoto } from '#gateway/features/transports/telegram.js';
import { requireWhatsApp } from '#gateway/features/transports/whatsapp.js';
import {
  communicationConnections as channels,
  channelContacts as contacts,
} from '#gateway/schema.js';

const lifetime = 24 * 60 * 60_000;
const retry = 15 * 60_000;
const maxBytes = 150_000;

async function photo(
  channel: ChannelRow,
  address: string,
  scope: 'direct' | 'group',
  signal: AbortSignal,
) {
  if (channel.type === 'telegram')
    return telegramPhoto(channel, address, scope === 'group', signal);
  const device = await requireWhatsApp(channel, signal);
  const url = await device.socket.profilePictureUrl(address, 'preview', 5000);
  if (!url) return;
  const target = new URL(url);
  const domains = ['.whatsapp.net', '.whatsapp.com', '.fbcdn.net'];
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.port ||
    !domains.some((domain) => target.hostname.endsWith(domain))
  )
    return;

  const response = await fetch(target, { redirect: 'error', signal });
  if (!response.ok || !response.body) return;
  return response.body;
}

async function imageData(stream: ReadableStream<Uint8Array>) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > maxBytes) return null;
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const type =
    bytes[0] === 0xff && bytes[1] === 0xd8
      ? 'image/jpeg'
      : bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        ? 'image/png'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          ? 'image/webp'
          : undefined;
  return type ? `data:${type};base64,${bytes.toString('base64')}` : null;
}

export async function refreshAvatars(whatsapp: string[], signal: AbortSignal) {
  const threshold = new Date(Date.now() - lifetime);
  const stale = or(isNull(contacts.avatarCheckedAt), lt(contacts.avatarCheckedAt, threshold));
  const batch = await db
    .select({
      id: contacts.id,
      address: contacts.chatId,
      scope: contacts.scope,
      channel: channels,
    })
    .from(contacts)
    .innerJoin(channels, eq(contacts.channelId, channels.id))
    .where(
      and(
        stale,
        gatewayTenantScope(channels.tenantId),
        ne(contacts.status, 'blocked'),
        eq(channels.enabled, true),
        eq(channels.connection, 'connected'),
        or(
          eq(channels.type, 'telegram'),
          whatsapp.length ? inArray(channels.id, whatsapp) : undefined,
        ),
      ),
    )
    .orderBy(sql`${contacts.avatarCheckedAt} nulls first`)
    .limit(4);
  await Promise.all(
    batch.map(async ({ id, address, scope, channel }) => {
      const now = new Date();
      const [claimed] = await db
        .update(contacts)
        .set({ avatarCheckedAt: now })
        .where(and(stale, eq(contacts.id, id), eq(contacts.tenantId, channel.tenantId)))
        .returning({ id: contacts.id });
      if (!claimed) return;

      const receipt = and(eq(contacts.id, id), eq(contacts.avatarCheckedAt, now));
      try {
        const stream = await photo(
          channel,
          address,
          scope,
          AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        );
        await db
          .update(contacts)
          .set({ avatar: stream ? await imageData(stream) : null })
          .where(receipt);
      } catch {
        await db
          .update(contacts)
          .set({ avatarCheckedAt: new Date(now.getTime() - lifetime + retry) })
          .where(receipt);
      }
    }),
  );
}
