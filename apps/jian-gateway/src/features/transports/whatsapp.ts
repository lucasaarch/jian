/**
 * Own a linked-device socket only while this Gateway holds its PostgreSQL
 * lease. Pairing, credentials and message callbacks use that lease as a
 * write fence. Retrying after a lost replica opens the same stored device.
 */
import type {
  AnyMessageContent,
  AuthenticationCreds,
  AuthenticationState,
  Contact,
  SignalDataTypeMap,
  WAMessage,
  WASocket,
} from 'baileys';
import { and, eq, inArray } from 'drizzle-orm';
import pino from 'pino';
import QRCode from 'qrcode';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { acceptIncoming } from '#gateway/features/channels/contacts.js';
import { ChannelError } from '#gateway/features/channels/protocol.js';
import {
  savePersonalChats,
  savePersonalMessages,
} from '#gateway/features/plugins/whatsapp/history.js';
import { warn } from '#gateway/logger.js';
import {
  communicationConnections,
  linkedWhatsAppKeys as keys,
  personalChats,
  personalMessages,
} from '#gateway/schema.js';
import {
  availableWhatsAppConnections,
  type ChannelLease,
  type ChannelRow,
  channelFence,
  claimWhatsApp,
  renewWhatsApp,
  secretScope,
  updateWhatsApp,
} from './connections.js';
import { sealWhatsAppAttachment } from './media.js';

type Library = typeof import('baileys');
type Admission = { signal: AbortSignal; release(): void };
export type AdmitChannel = (tenantId: string) => Promise<Admission | undefined> | undefined;
type Device = {
  channel: ChannelLease;
  socket: WASocket;
  connected: boolean;
  deadline: number;
  pending: Promise<unknown>;
  admission?: Admission;
};
const devices = new Map<string, Device>();
const socketLog = pino({ level: 'silent' });
const deadlineMs = 30_000;

export function whatsAppAddress(lib: Library, address: string | null | undefined) {
  if (!address) return undefined;
  const value = lib.jidNormalizedUser(address);
  return /^\d+(?:-\d+)?@(s\.whatsapp\.net|lid|g\.us)$/.test(value) ? value : undefined;
}

function statusCode(error: unknown) {
  if (!error || typeof error !== 'object' || !('output' in error)) return;
  const output = error.output;
  if (
    output &&
    typeof output === 'object' &&
    'statusCode' in output &&
    typeof output.statusCode === 'number'
  )
    return output.statusCode;
}

async function linkedAuth(channel: ChannelLease, lib: Library): Promise<AuthenticationState> {
  const creds = channel.secret
    ? (JSON.parse(
        await credentials.open(secretScope(channel, 'whatsapp-creds'), channel.secret),
        lib.BufferJSON.reviver,
      ) as AuthenticationCreds)
    : lib.initAuthCreds();
  return {
    creds,
    keys: {
      async get<T extends keyof SignalDataTypeMap>(category: T, ids: string[]) {
        if (!ids.length) return {};
        const rows = await db
          .select()
          .from(keys)
          .where(
            and(
              eq(keys.channelId, channel.id),
              eq(keys.category, category),
              inArray(keys.key, ids),
            ),
          );
        return Object.fromEntries(
          await Promise.all(
            rows.map(async (row) => {
              const value = JSON.parse(
                await credentials.open(
                  secretScope(channel, `signal:${category}:${row.key}`),
                  row.value,
                ),
                lib.BufferJSON.reviver,
              );
              return [
                row.key,
                category === 'app-state-sync-key'
                  ? lib.proto.Message.AppStateSyncKeyData.fromObject(value)
                  : value,
              ];
            }),
          ),
        ) as Record<string, SignalDataTypeMap[T]>;
      },
      async set(data) {
        await db.transaction(async (tx) => {
          const [owned] = await tx
            .select({ id: communicationConnections.id })
            .from(communicationConnections)
            .where(channelFence(channel))
            .for('update');
          if (!owned) throw new ChannelError(409, 'The linked device moved to another Gateway.');

          for (const [category, entries] of Object.entries(data)) {
            for (const [key, value] of Object.entries(entries ?? {})) {
              if (value == null) {
                await tx
                  .delete(keys)
                  .where(
                    and(
                      eq(keys.channelId, channel.id),
                      eq(keys.category, category),
                      eq(keys.key, key),
                    ),
                  );
                continue;
              }
              const envelope = await credentials.seal(
                secretScope(channel, `signal:${category}:${key}`),
                JSON.stringify(value, lib.BufferJSON.replacer),
              );
              await tx
                .insert(keys)
                .values({ channelId: channel.id, category, key, value: envelope })
                .onConflictDoUpdate({
                  target: [keys.channelId, keys.category, keys.key],
                  set: { value: envelope },
                });
            }
          }
        });
      },
    },
  };
}

function disconnect(device: Device) {
  if (devices.get(device.channel.id) !== device) return;
  devices.delete(device.channel.id);
  device.connected = false;
  device.admission?.release();
  device.socket.end(undefined);
}

async function release(device: Device, error: string | null, retryMs: number, logout = false) {
  disconnect(device);
  if (logout) {
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(communicationConnections)
        .set({
          desired: false,
          connection: 'disconnected',
          error,
          address: null,
          leaseId: null,
          leaseUntil: null,
          qr: null,
          secret: null,
        })
        .where(channelFence(device.channel))
        .returning({ id: communicationConnections.id });
      if (updated) {
        await tx.delete(keys).where(eq(keys.channelId, updated.id));
        if (device.channel.personal) {
          await tx.delete(personalChats).where(eq(personalChats.channelId, updated.id));
          await tx.delete(personalMessages).where(eq(personalMessages.channelId, updated.id));
        }
      }
    });
    return;
  }
  await updateWhatsApp(device.channel, {
    connection: error ? 'error' : 'connecting',
    error,
    leaseId: null,
    leaseUntil: null,
    qr: null,
    nextConnectAt: new Date(Date.now() + retryMs),
  });
}

async function acceptBatch(device: Device, lib: Library, batch: WAMessage[]) {
  const { channel, socket } = device;
  const ownerAddresses = [socket.user?.id, socket.user?.lid].map((jid) =>
    whatsAppAddress(lib, jid),
  );
  const archive: Parameters<typeof savePersonalMessages>[1] = [];
  const names: Parameters<typeof savePersonalChats>[1] = [];

  for (const entry of batch) {
    if (!entry.message || (!channel.personal && entry.key.fromMe)) continue;
    const address = whatsAppAddress(lib, entry.key.remoteJid);
    const providerId = entry.key.id;
    if (!address || !providerId) continue;
    const group = address.endsWith('@g.us');
    const original = entry.message.ephemeralMessage?.message ?? entry.message;
    if (
      original.viewOnceMessage ||
      original.viewOnceMessageV2 ||
      original.viewOnceMessageV2Extension
    )
      continue;
    if (channel.personal && entry.message.ephemeralMessage) continue;

    const message = lib.normalizeMessageContent(entry.message);
    if (!message) continue;
    const item =
      message.imageMessage ??
      message.audioMessage ??
      message.documentMessage ??
      message.stickerMessage ??
      message.videoMessage;
    if (item && 'viewOnce' in item && item.viewOnce) continue;
    const text = (
      message.conversation ??
      message.extendedTextMessage?.text ??
      message.imageMessage?.caption ??
      message.documentMessage?.caption ??
      message.videoMessage?.caption ??
      ''
    )
      .replaceAll('\0', ' ')
      .slice(0, 16_000);
    if (!text.trim() && !item) continue;

    const reference = message.extendedTextMessage?.contextInfo ?? item?.contextInfo;
    if (channel.personal && reference?.expiration) continue;
    const targets = [reference?.participant, ...(reference?.mentionedJid ?? [])];
    const addressed =
      !group ||
      targets.some((jid) => {
        const address = whatsAppAddress(lib, jid);
        return address && ownerAddresses.includes(address);
      });
    const id = `${address}:${providerId}`;
    const attachment =
      channel.personal || addressed
        ? await sealWhatsAppAttachment(message, channel, id)
        : undefined;
    const author = group
      ? undefined
      : !entry.key.fromMe
        ? entry.pushName?.slice(0, 200)
        : undefined;

    if (channel.personal) {
      const ms = Number(entry.messageTimestamp ?? 0) * 1000;
      const stamp = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
      const quoted = reference?.quotedMessage;
      const quoteText = quoted?.conversation ?? quoted?.extendedTextMessage?.text;
      if (!Number.isNaN(stamp.getTime()))
        archive.push({
          chatId: address,
          id: providerId,
          text,
          at: stamp,
          fromMe: entry.key.fromMe === true,
          participant: whatsAppAddress(lib, entry.key.participant),
          quote:
            reference?.stanzaId || quoteText
              ? { id: reference?.stanzaId ?? undefined, text: quoteText?.slice(0, 1600) }
              : undefined,
          attachment: attachment?.toString('base64'),
        });
      if (author) names.push({ chatId: address, name: author, priority: 1 });
    } else if (text || attachment) {
      await acceptIncoming(
        channel,
        {
          id,
          address,
          text,
          attachment,
          addressed,
          title: author,
          sender: entry.pushName?.slice(0, 200),
          scope: group ? 'group' : 'direct',
          handle: whatsAppAddress(lib, entry.key.remoteJidAlt),
        },
        channel,
      );
    }
  }
  if (archive.length) await savePersonalMessages(channel, archive);
  if (names.length) await savePersonalChats(channel, names);
}

async function openDevice(channel: ChannelLease, admission?: Admission) {
  const lib = await import('baileys');
  const auth = await linkedAuth(channel, lib);
  admission?.signal.throwIfAborted();
  const socket = lib.default({
    auth,
    logger: socketLog,
    browser: ['Jian', 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => channel.personal,
  });
  const device: Device = {
    channel,
    socket,
    connected: false,
    deadline: Date.now() + deadlineMs,
    pending: Promise.resolve(),
    admission,
  };
  devices.set(channel.id, device);

  function serial(operation: () => Promise<unknown>) {
    device.pending = device.pending
      .then(async () => {
        if (devices.get(channel.id) === device) await operation();
      })
      .catch(() => {
        warn('WhatsApp device update failed', { channelId: channel.id });
        return release(device, 'Could not save the linked device state. Retrying.', 2500).catch(
          () => warn('Could not update WhatsApp retry state', { channelId: channel.id }),
        );
      });
  }
  async function saveCredentials() {
    const secret = await credentials.seal(
      secretScope(channel, 'whatsapp-creds'),
      JSON.stringify(auth.creds, lib.BufferJSON.replacer),
    );
    if (!(await updateWhatsApp(channel, { secret }))) disconnect(device);
  }

  socket.ev.on('creds.update', () => serial(saveCredentials));
  socket.ev.on('connection.update', (event) =>
    serial(async () => {
      if (event.qr) {
        const value = await QRCode.toDataURL(event.qr, { width: 240, margin: 1 });
        const qr = await credentials.seal(secretScope(channel, `qr:${channel.generation}`), value);
        if (!(await updateWhatsApp(channel, { connection: 'qr', error: null, qr })))
          disconnect(device);
        device.deadline = Date.now() + deadlineMs;
      }
      if (event.connection === 'open') {
        await saveCredentials();
        const address = whatsAppAddress(lib, socket.user?.id)?.split('@')[0] ?? null;
        if (
          !(await updateWhatsApp(channel, {
            connection: 'connected',
            qr: null,
            error: null,
            address,
          }))
        )
          return disconnect(device);
        device.connected = true;
      }
      if (event.connection === 'close') {
        const reason = statusCode(event.lastDisconnect?.error);
        if (reason === lib.DisconnectReason.loggedOut)
          return release(device, 'The linked device was signed out.', 0, true);
        if (reason === lib.DisconnectReason.restartRequired) return release(device, null, 250);
        await release(device, 'WhatsApp did not respond. Retrying automatically.', 2500);
      }
    }),
  );
  socket.ev.on('messages.upsert', ({ messages, type }) => {
    if (channel.personal || type === 'notify') serial(() => acceptBatch(device, lib, messages));
  });

  if (channel.personal) {
    function contactNames(
      contacts: Partial<Contact>[],
      aliases: { lid: string; pn: string }[] = [],
    ) {
      const directory = new Map(
        aliases.flatMap(({ lid, pn }) => [
          [lid, pn],
          [pn, lid],
        ]),
      );
      return contacts.flatMap((contact) => {
        const name = contact.name ?? contact.notify ?? contact.verifiedName;
        if (!name || !/\p{L}/u.test(name) || /[∙•·]/u.test(name)) return [];
        const ids = [contact.id, contact.lid, contact.phoneNumber].flatMap((id) => {
          const address = whatsAppAddress(lib, id);
          if (!address) return [];
          return [address, directory.get(address)].filter((value): value is string =>
            Boolean(value),
          );
        });
        return [...new Set(ids)].map((chatId) => ({
          chatId,
          name,
          priority: contact.name ? 4 : 2,
        }));
      });
    }

    socket.ev.on('messaging-history.set', ({ messages, contacts, chats, lidPnMappings }) =>
      serial(async () => {
        await savePersonalChats(channel, [
          ...contactNames(contacts, lidPnMappings),
          ...chats.flatMap((chat) => {
            const chatId = whatsAppAddress(lib, chat.id);
            return chatId
              ? [
                  {
                    chatId,
                    name:
                      chat.name && /\p{L}/u.test(chat.name) && !/[∙•·]/u.test(chat.name)
                        ? chat.name
                        : undefined,
                    priority: 3,
                    archived: chat.archived ?? undefined,
                    unread: chat.unreadCount ?? undefined,
                  },
                ]
              : [];
          }),
        ]);
        await acceptBatch(device, lib, messages);
      }),
    );
    socket.ev.on('contacts.upsert', (contacts) =>
      serial(() => savePersonalChats(channel, contactNames(contacts))),
    );
    socket.ev.on('contacts.update', (contacts) =>
      serial(() => savePersonalChats(channel, contactNames(contacts))),
    );
    socket.ev.on('chats.upsert', (chats) =>
      serial(() =>
        savePersonalChats(
          channel,
          chats.flatMap((chat) => {
            const chatId = whatsAppAddress(lib, chat.id);
            return chatId
              ? [
                  {
                    chatId,
                    archived: chat.archived ?? undefined,
                    unread: chat.unreadCount ?? undefined,
                  },
                ]
              : [];
          }),
        ),
      ),
    );
    socket.ev.on('chats.update', (chats) =>
      serial(() =>
        savePersonalChats(
          channel,
          chats.flatMap((chat) => {
            const chatId = whatsAppAddress(lib, chat.id);
            return chatId
              ? [
                  {
                    chatId,
                    archived: chat.archived ?? undefined,
                    unread: chat.unreadCount ?? undefined,
                    incremental: chat.unreadCount !== 0,
                  },
                ]
              : [];
          }),
        ),
      ),
    );
  }
}

export async function maintainWhatsApp(signal: AbortSignal, admitChannel?: AdmitChannel) {
  for (const device of devices.values()) {
    if (device.admission?.signal.aborted) await release(device, null, 0);
    else if (!(await renewWhatsApp(device.channel))) disconnect(device);
    else if (!device.connected && device.deadline < Date.now())
      await release(device, 'WhatsApp pairing timed out. Retrying automatically.', 2500);
  }

  if (signal.aborted) return;
  await Promise.all(
    (await availableWhatsAppConnections(24)).map(async (candidate) => {
      const admission = await admitChannel?.(candidate.tenantId);
      if (admitChannel && !admission) return;
      const channel = await claimWhatsApp(candidate);
      if (!channel) return admission?.release();
      try {
        await openDevice(channel, admission);
      } catch {
        admission?.release();
        await updateWhatsApp(channel, {
          connection: 'error',
          error: 'Could not open the linked device. Retrying automatically.',
          leaseId: null,
          leaseUntil: null,
          nextConnectAt: new Date(Date.now() + 2500),
        });
      }
    }),
  );
}

export async function stopWhatsApp() {
  for (const device of devices.values()) {
    await device.pending.catch(() => {});
    await release(device, null, 0);
  }
}

export function whatsappOnline(id: string) {
  return devices.get(id)?.connected === true;
}

export function availableWhatsAppChannels() {
  return [...devices.values()]
    .filter(({ connected }) => connected)
    .map(({ channel }) => channel.id);
}

export async function requireWhatsApp(channel: ChannelRow, signal: AbortSignal) {
  const device = devices.get(channel.id);
  if (!device?.connected || device.channel.generation !== channel.generation)
    throw new ChannelError(503, 'The WhatsApp device is temporarily unavailable on this Gateway.');
  signal.throwIfAborted();
  device.admission?.signal.throwIfAborted();
  const [owned] = await db
    .select({ id: communicationConnections.id })
    .from(communicationConnections)
    .where(channelFence(device.channel));
  if (!owned || !device.connected)
    throw new ChannelError(503, 'The WhatsApp device moved to another Gateway.');
  return device;
}

export async function sendWhatsApp(
  channel: ChannelRow,
  address: string,
  content: AnyMessageContent,
  signal: AbortSignal,
) {
  const device = await requireWhatsApp(channel, signal);
  return device.socket.sendMessage(address, content);
}
