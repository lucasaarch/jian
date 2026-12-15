import { randomUUID } from 'node:crypto';
import type {
  AnyMessageContent,
  AuthenticationCreds,
  AuthenticationState,
  ChatModification,
  ChatUpdate,
  Contact,
  SignalDataTypeMap,
  WAMessage,
  WASocket,
} from 'baileys';
import { and, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import pino from 'pino';
import QRCode from 'qrcode';
import { ChannelError, type Incoming } from '../../core/channels/channel.js';
import type { Logger } from '../../core/ports/index.js';
import { channelAuth, channelConnections, channels } from '../database/schema.js';
import type { CipherEnvelope, MasterKeyring } from '../security/master-keyring.js';
import {
  type ChannelRow,
  type ChannelStore,
  channelScope,
  scopedChannel,
} from './channel-store.js';

import { maintainTyping } from './typing.js';
import { whatsappMedia } from './whatsapp-media.js';

type Baileys = typeof import('baileys');
type Connection = typeof channelConnections.$inferSelect;
type Pairing = {
  channel: ChannelRow;
  state: Connection;
  socket: WASocket;
  open: boolean;
  deadline: number;
  writes: Promise<void>;
};
type SavedAuth = { creds: AuthenticationCreds; keys: Record<string, Record<string, unknown>> };
const socketLogger = pino({ level: 'silent' });
const leaseMs = 18_000;
const handshakeMs = 30_000;
const retryMs = 15_000;
// The keyring limits each envelope to 1 MiB. Persist larger synced key stores in
// independently authenticated slices, atomically in the existing JSONB column.
const authSliceBytes = 512 * 1024;
const maxAuthSlices = 128;
type AuthEnvelope = CipherEnvelope | { version: 2; parts: CipherEnvelope[] };

function statusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || !error || !('output' in error)) return undefined;
  const output = error.output;
  return typeof output === 'object' &&
    output &&
    'statusCode' in output &&
    typeof output.statusCode === 'number'
    ? output.statusCode
    : undefined;
}

function identity(jid: string | undefined | null, lib: Baileys): string | undefined {
  if (!jid) return undefined;
  const normalized = lib.jidNormalizedUser(jid);
  return /^\d+@(s\.whatsapp\.net|g\.us|lid)$/.test(normalized) || /^\d+-\d+@g\.us$/.test(normalized)
    ? normalized
    : undefined;
}

function incoming(
  message: WAMessage,
  socket: WASocket,
  lib: Baileys,
  channel: ChannelRow,
  keyring: MasterKeyring,
): Incoming | null {
  if (message.key.fromMe) return null;
  const address = identity(message.key.remoteJid, lib);
  if (!address || !message.key.id) return null;
  const group = address.endsWith('@g.us');
  const actor = group ? identity(message.key.participant, lib) : address;
  if (!actor) return null;
  const content = lib.normalizeMessageContent(message.message);
  if (!content) return null;
  const id = `${address}:${message.key.id}`;
  const attachment =
    content.imageMessage ??
    content.audioMessage ??
    content.documentMessage ??
    content.videoMessage ??
    content.stickerMessage;
  const original = message.message?.ephemeralMessage?.message ?? message.message;
  if (
    original?.viewOnceMessage ||
    original?.viewOnceMessageV2 ||
    original?.viewOnceMessageV2Extension ||
    (attachment && 'viewOnce' in attachment && attachment.viewOnce)
  )
    return null;
  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.documentMessage?.caption ||
    content.videoMessage?.caption ||
    '';
  if (!text.trim() && !attachment) return null;
  const context = content.extendedTextMessage?.contextInfo ?? attachment?.contextInfo;
  const accounts = [identity(socket.user?.id, lib), identity(socket.user?.lid, lib)].filter(
    (id): id is string => Boolean(id),
  );
  const addressed =
    !group ||
    [context?.participant, ...(context?.mentionedJid ?? [])].some((jid) =>
      accounts.includes(identity(jid, lib) ?? ''),
    );
  return {
    id,
    media: addressed ? whatsappMedia(content, channel, id, keyring) : undefined,
    address,
    actor,
    scope: group ? 'group' : 'direct',
    addressed,
    text: text.trim().slice(0, 16000),
    title: group ? undefined : message.pushName?.slice(0, 200),
  };
}

export type PersonalChatUpdate = {
  chat: string;
  unreadCount?: number;
  archived?: boolean;
  incremental?: boolean;
};

export type PersonalMessage = {
  chat: string;
  id: string;
  text: string;
  name?: string;
  fromMe: boolean;
  participant?: string;
  timestamp: Date;
  quote?: { id?: string; text?: string };
  media?: { kind: string; reference: CipherEnvelope };
};

export type PersonalName = { chat: string; name: string; priority: number };

export class WhatsAppChannels {
  private readonly owner = randomUUID();
  private readonly devices = new Map<string, Pairing>();
  private readonly starts = new Set<string>();

  constructor(
    private readonly store: ChannelStore,
    private readonly keyring: MasterKeyring,
    private readonly logger: Logger,
    private readonly archivePersonal: (
      channel: ChannelRow,
      message: PersonalMessage,
      fence: ReturnType<WhatsAppChannels['owns']>,
    ) => Promise<void> = async () => {},
    private readonly savePersonalNames: (
      channel: ChannelRow,
      names: PersonalName[],
      fence: ReturnType<WhatsAppChannels['owns']>,
    ) => Promise<void> = async () => {},
    private readonly savePersonalChats: (
      channel: ChannelRow,
      chats: PersonalChatUpdate[],
      fence: ReturnType<WhatsAppChannels['owns']>,
      snapshotStartedAt?: Date,
    ) => Promise<void> = async () => {},
  ) {}

  private scope(channel: ChannelRow) {
    return and(
      eq(channelConnections.channelId, channel.id),
      eq(channelConnections.tenantId, channel.tenantId),
      eq(channelConnections.profileId, channel.profileId),
    );
  }

  private owns(channel: ChannelRow, generation: number) {
    return and(
      this.scope(channel),
      eq(channelConnections.owner, this.owner),
      eq(channelConnections.desired, true),
      eq(channelConnections.generation, generation),
      gt(channelConnections.leaseUntil, Date.now()),
    );
  }

  private authScope(channel: ChannelRow) {
    return and(
      eq(channelAuth.channelId, channel.id),
      eq(channelAuth.tenantId, channel.tenantId),
      eq(channelAuth.profileId, channel.profileId),
    );
  }

  private authName(channel: ChannelRow) {
    return `channel:${channel.id}:whatsapp-auth`;
  }

  private async loadAuth(channel: ChannelRow, lib: Baileys): Promise<SavedAuth> {
    const [row] = await this.store.db
      .select({ chunks: channelAuth.chunks })
      .from(channelAuth)
      .where(this.authScope(channel));
    if (!row) return { creds: lib.initAuthCreds(), keys: {} };
    const envelope = row.chunks as AuthEnvelope;
    const context = this.authName(channel);
    let bytes: Buffer;
    if (envelope.version === 2) {
      const { parts } = envelope;
      if (!Array.isArray(parts) || !parts.length || parts.length > maxAuthSlices)
        throw new Error('Invalid linked device credential segments.');
      bytes = Buffer.concat(
        parts.map((part, index) =>
          Buffer.from(
            this.keyring
              .decryptCredential(channel.tenantId, `${context}:${parts.length}:${index}`, part)
              .toString('ascii'),
            'base64',
          ),
        ),
      );
    } else {
      bytes = this.keyring.decryptCredential(channel.tenantId, context, envelope);
    }
    return JSON.parse(bytes.toString('utf8'), lib.BufferJSON.reviver) as SavedAuth;
  }

  private async saveAuth(channel: ChannelRow, generation: number, auth: SavedAuth, lib: Baileys) {
    const serialized = JSON.stringify(auth, lib.BufferJSON.replacer);
    const bytes = Buffer.from(serialized);
    const context = this.authName(channel);
    const count = Math.ceil(bytes.length / authSliceBytes);
    if (count > maxAuthSlices)
      throw new Error('Linked device credentials exceed the storage limit.');
    const chunks: AuthEnvelope =
      count <= 1
        ? this.keyring.encryptCredential(channel.tenantId, context, serialized)
        : {
            version: 2,
            parts: Array.from({ length: count }, (_, index) =>
              this.keyring.encryptCredential(
                channel.tenantId,
                `${context}:${count}:${index}`,
                bytes
                  .subarray(index * authSliceBytes, (index + 1) * authSliceBytes)
                  .toString('base64'),
              ),
            ),
          };
    await this.store.db.transaction(async (tx) => {
      const [state] = await tx
        .select({ channelId: channelConnections.channelId })
        .from(channelConnections)
        .where(this.owns(channel, generation))
        .for('update');
      if (!state) throw new ChannelError(409, 'The linked device was replaced.');
      await tx
        .insert(channelAuth)
        .values({
          tenantId: channel.tenantId,
          profileId: channel.profileId,
          channelId: channel.id,
          chunks,
        })
        .onConflictDoUpdate({
          target: channelAuth.channelId,
          set: { chunks, updatedAt: new Date() },
          where: this.authScope(channel),
        });
      await tx
        .update(channelConnections)
        .set({ sessionSavedAt: new Date() })
        .where(this.owns(channel, generation));
    });
  }

  private async status(channel: ChannelRow, generation: number, values: Partial<Connection>) {
    const [saved] = await this.store.db
      .update(channelConnections)
      .set({ ...values, updatedAt: new Date() })
      .where(this.owns(channel, generation))
      .returning({ id: channelConnections.channelId });
    return Boolean(saved);
  }

  private async failed(channel: ChannelRow, generation: number, message: string, code?: number) {
    const retry = code !== 405;
    const saved = await this.status(channel, generation, {
      status: 'error',
      error: retry ? `${message} Retrying automatically.` : message,
      desired: retry,
      owner: null,
      leaseUntil: null,
      qr: null,
      qrExpiresAt: null,
      retryAt: retry ? Date.now() + retryMs : null,
    });
    if (saved)
      this.logger.warn('WhatsApp connection failed', {
        channelId: channel.id,
        code,
        reason: message,
        retry,
      });
  }

  private async start(channel: ChannelRow, state: Connection, signal: AbortSignal) {
    const lib = await import('baileys');
    signal.throwIfAborted();
    const saved = await this.loadAuth(channel, lib);
    let device: Pairing;
    const write = () => {
      device.writes = device.writes.then(() =>
        this.saveAuth(channel, state.generation, saved, lib),
      );
      void device.writes.catch((error: unknown) => {
        if (this.devices.get(channel.id) !== device) return;
        this.disconnect(device, false);
        if (signal.aborted || (error instanceof ChannelError && error.status === 409)) return;
        void this.failed(
          channel,
          state.generation,
          'Could not save WhatsApp linked device credentials.',
        ).catch(() =>
          this.logger.warn('Could not update linked device status', { channelId: channel.id }),
        );
      });
      return device.writes;
    };
    const auth: AuthenticationState = {
      creds: saved.creds,
      keys: {
        get: <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const result: Record<string, SignalDataTypeMap[T]> = {};
          for (const id of ids) {
            const value = saved.keys[type]?.[id];
            if (value === undefined || value === null) continue;
            result[id] = (
              type === 'app-state-sync-key'
                ? lib.proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>)
                : value
            ) as SignalDataTypeMap[T];
          }
          return result;
        },
        set: async (data) => {
          for (const [type, changes] of Object.entries(data)) {
            saved.keys[type] ??= Object.create(null) as Record<string, unknown>;
            const bucket = saved.keys[type];
            for (const [id, value] of Object.entries(changes ?? {})) {
              if (value == null) delete bucket[id];
              else
                Object.defineProperty(bucket, id, {
                  value,
                  configurable: true,
                  enumerable: true,
                  writable: true,
                });
            }
          }
          await write();
        },
      },
    };
    const socket = lib.default({
      auth,
      logger: socketLogger,
      browser: ['Jian Gateway', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: ({ syncType }) =>
        channel.personal &&
        (syncType === lib.proto.HistorySync.HistorySyncType.RECENT ||
          syncType === lib.proto.HistorySync.HistorySyncType.FULL ||
          syncType === lib.proto.HistorySync.HistorySyncType.PUSH_NAME ||
          syncType === lib.proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP),
    });
    device = {
      channel,
      state,
      socket,
      open: false,
      deadline: Date.now() + handshakeMs,
      writes: Promise.resolve(),
    };
    this.devices.set(channel.id, device);
    this.logger.info('WhatsApp connection started', { channelId: channel.id });
    socket.ev.on('creds.update', (update) => {
      Object.assign(saved.creds, update);
      if (this.devices.get(channel.id) === device) void write().catch(() => {});
    });
    socket.ev.on('connection.update', (event) => {
      if (this.devices.get(channel.id) !== device) return;
      void (async () => {
        if (event.qr && !device.open) {
          const qr = await QRCode.toDataURL(event.qr, { margin: 2, width: 320 });
          if (this.devices.get(channel.id) !== device || device.open) return;
          // Baileys rotates the first QR after 60 seconds, then every 20 seconds.
          device.deadline = Date.now() + 65_000;
          const ready = await this.status(channel, state.generation, {
            status: 'qr',
            qr: this.store.encryptPairingCode(channel, state.generation, qr),
            qrExpiresAt: Date.now() + 55_000,
          });
          if (ready) this.logger.info('WhatsApp pairing QR ready', { channelId: channel.id });
        } else if (event.connection === 'open') {
          await write();
          const accountId = identity(socket.user?.id, lib) ?? null;
          if (
            channel.personal &&
            (!accountId || (channel.address && channel.address !== accountId))
          ) {
            await this.status(channel, state.generation, {
              status: 'error',
              error: 'Disconnect this plugin before linking a different WhatsApp account.',
              desired: false,
              owner: null,
              leaseUntil: null,
              qr: null,
              qrExpiresAt: null,
            });
            this.disconnect(device, false);
            return;
          }
          if (
            await this.status(channel, state.generation, {
              status: 'connected',
              accountId,
              error: null,
              qr: null,
              qrExpiresAt: null,
            })
          ) {
            device.open = true;
            this.logger.info('WhatsApp connected', { channelId: channel.id });
            await this.store.db
              .update(channels)
              .set({ address: accountId })
              .where(scopedChannel(channelScope(channel), channel.personal));
          }
        } else if (event.connection === 'close') {
          this.devices.delete(channel.id);
          await device.writes.catch(() => {});
          const code = statusCode(event.lastDisconnect?.error);
          if (code === lib.DisconnectReason.loggedOut) {
            this.logger.info('WhatsApp device logged out', { channelId: channel.id, code });
            await this.store.db.transaction(async (tx) => {
              const [retired] = await tx
                .update(channelConnections)
                .set({
                  desired: false,
                  status: 'disconnected',
                  qr: null,
                  qrExpiresAt: null,
                  owner: null,
                  leaseUntil: null,
                  accountId: null,
                  error: 'Link this WhatsApp device again.',
                  updatedAt: new Date(),
                })
                .where(this.owns(channel, state.generation))
                .returning({ id: channelConnections.channelId });
              if (retired) await tx.delete(channelAuth).where(this.authScope(channel));
            });
          } else if (code === lib.DisconnectReason.restartRequired) {
            // WhatsApp requests a fresh socket after the user scans the QR.
            await this.status(channel, state.generation, {
              status: 'connecting',
              owner: null,
              leaseUntil: null,
              qr: null,
              qrExpiresAt: null,
              retryAt: Date.now() + 2_000,
            });
          } else {
            const reason =
              code === 405
                ? 'WhatsApp rejected this client (405). Update and restart the gateway, then reconnect.'
                : code
                  ? `WhatsApp closed the connection (${code}).`
                  : 'WhatsApp closed the connection.';
            await this.failed(channel, state.generation, reason, code);
          }
        }
      })().catch(async () => {
        this.disconnect(device, false);
        await this.failed(
          channel,
          state.generation,
          'Could not update the WhatsApp connection.',
        ).catch(() => this.logger.warn('Linked device update failed', { channelId: channel.id }));
      });
    });
    const archive = (messages: WAMessage[], names = new Map<string, string>()) => {
      void (async () => {
        for (const message of messages) {
          if (signal.aborted || this.devices.get(channel.id) !== device) return;
          const chat = identity(message.key.remoteJid, lib);
          const id = message.key.id;
          // Archive ordinary text only. Ephemeral and view-once payloads are excluded.
          const content = message.message;
          const item =
            content?.imageMessage ??
            content?.documentMessage ??
            content?.audioMessage ??
            content?.stickerMessage ??
            content?.videoMessage;
          const context = content?.extendedTextMessage?.contextInfo ?? item?.contextInfo;
          if (context?.expiration || (item && 'viewOnce' in item && item.viewOnce)) continue;
          const text =
            content?.conversation ??
            content?.extendedTextMessage?.text ??
            content?.imageMessage?.caption ??
            content?.documentMessage?.caption ??
            content?.videoMessage?.caption ??
            '';
          const quoted = context?.quotedMessage;
          const quote =
            context?.stanzaId || quoted
              ? {
                  id: context?.stanzaId ?? undefined,
                  text: (
                    quoted?.conversation ??
                    quoted?.extendedTextMessage?.text ??
                    quoted?.imageMessage?.caption ??
                    quoted?.documentMessage?.caption
                  )?.slice(0, 1600),
                }
              : undefined;
          const kind = content?.imageMessage
            ? 'image'
            : content?.audioMessage
              ? 'audio'
              : content?.documentMessage
                ? 'document'
                : content?.stickerMessage
                  ? 'sticker'
                  : content?.videoMessage
                    ? 'video'
                    : undefined;
          const reference =
            chat && id && content && kind
              ? whatsappMedia(content, channel, `${chat}:${id}`, this.keyring)
              : undefined;
          const timestamp = Number(message.messageTimestamp ?? 0) * 1000;
          if (chat && id && (text.trim() || (kind && reference)) && Number.isFinite(timestamp)) {
            await this.archivePersonal(
              channel,
              {
                chat,
                id,
                text: text.slice(0, 16000),
                participant: identity(message.key.participant, lib),
                quote,
                media: kind && reference ? { kind, reference } : undefined,
                name: (
                  names.get(chat) ??
                  (!chat.endsWith('@g.us') && !message.key.fromMe ? message.pushName : undefined)
                )?.slice(0, 200),
                fromMe: message.key.fromMe === true,
                timestamp: new Date(timestamp || Date.now()),
              },
              this.owns(channel, state.generation),
            );
          }
        }
      })().catch(() =>
        this.logger.warn('Personal WhatsApp history could not be stored', {
          channelId: channel.id,
        }),
      );
    };
    if (channel.personal) {
      const collect = (
        contacts: Partial<Contact>[],
        titles: { id?: string | null; name?: string | null }[] = [],
      ) => {
        const names = new Map<string, PersonalName>();
        const add = (
          jid: string | undefined | null,
          value: string | undefined | null,
          priority: number,
        ) => {
          const chat = identity(jid, lib);
          const name = value?.trim().slice(0, 200);
          if (!chat || !name || /[∙•·]/u.test(name) || !/\p{L}/u.test(name)) return;
          if ((names.get(chat)?.priority ?? 0) > priority) return;
          names.set(chat, { chat, name, priority });
        };
        for (const contact of contacts) {
          const name = contact.name || contact.notify || contact.verifiedName;
          for (const jid of [contact.id, contact.lid, contact.phoneNumber])
            add(jid, name, contact.name ? 3 : 1);
        }
        for (const chat of titles) add(chat.id, chat.name, chat.id?.endsWith('@g.us') ? 3 : 2);
        return names;
      };
      const persist = (names: Map<string, PersonalName>) => {
        if (!names.size || signal.aborted || this.devices.get(channel.id) !== device) return;
        void this.savePersonalNames(
          channel,
          [...names.values()],
          this.owns(channel, state.generation),
        ).catch(() =>
          this.logger.warn('Personal WhatsApp contact names could not be stored', {
            channelId: channel.id,
          }),
        );
      };
      socket.ev.on('contacts.upsert', (contacts) => persist(collect(contacts)));
      socket.ev.on('contacts.update', (contacts) => persist(collect(contacts)));
      const persistChats = (chats: ChatUpdate[], snapshot: boolean) => {
        if (signal.aborted || this.devices.get(channel.id) !== device) return;
        const updates = chats.flatMap((entry): PersonalChatUpdate[] => {
          const chat = identity(entry.id, lib);
          const unreadCount =
            Number.isSafeInteger(entry.unreadCount) && Number(entry.unreadCount) >= -1
              ? Number(entry.unreadCount)
              : undefined;
          const archived = typeof entry.archived === 'boolean' ? entry.archived : undefined;
          return chat && (snapshot || unreadCount !== undefined || archived !== undefined)
            ? [
                {
                  chat,
                  unreadCount,
                  archived,
                  incremental: !snapshot && !!entry.messages?.length && (unreadCount ?? 0) > 0,
                },
              ]
            : [];
        });
        if (updates.length)
          void this.savePersonalChats(
            channel,
            updates,
            this.owns(channel, state.generation),
            snapshot ? state.updatedAt : undefined,
          ).catch(() =>
            this.logger.warn('Personal WhatsApp chat state could not be stored', {
              channelId: channel.id,
            }),
          );
      };
      socket.ev.on('chats.upsert', (chats) => {
        persist(collect([], chats));
        persistChats(chats, true);
      });
      socket.ev.on('chats.update', (chats) => {
        persist(collect([], chats));
        persistChats(chats, false);
      });
      socket.ev.on(
        'messaging-history.set',
        ({ messages, chats, contacts, lidPnMappings, syncType }) => {
          if (signal.aborted || this.devices.get(channel.id) !== device) return;
          this.logger.info('Personal WhatsApp history batch received', {
            channelId: channel.id,
            syncType,
            chats: chats.length,
            messages: messages.length,
            contacts: contacts.length,
          });
          const names = collect(contacts, chats);
          for (const { lid, pn } of lidPnMappings ?? []) {
            const left = identity(lid, lib);
            const right = identity(pn, lib);
            if (!left || !right) continue;
            const a = names.get(left);
            const b = names.get(right);
            const name = a && (!b || a.priority >= b.priority) ? a : b;
            if (!name) continue;
            names.set(left, { ...name, chat: left });
            names.set(right, { ...name, chat: right });
          }
          persist(names);
          persistChats(chats, true);
          archive(messages, new Map([...names].map(([id, entry]) => [id, entry.name])));
        },
      );
    }
    socket.ev.on('messages.upsert', ({ messages }) => {
      if (channel.personal) return archive(messages);
      if (this.devices.get(channel.id) !== device) return;
      void (async () => {
        for (const message of messages) {
          if (signal.aborted || this.devices.get(channel.id) !== device) return;
          const normalized = incoming(message, socket, lib, channel, this.keyring);
          if (normalized)
            await this.store.accept(channel, normalized, {
              generation: state.generation,
              owner: this.owner,
            });
        }
      })().catch(() =>
        this.logger.warn('A WhatsApp message could not be stored', { channelId: channel.id }),
      );
    });
  }

  private disconnect(device: Pairing, unlink: boolean) {
    if (this.devices.get(device.channel.id) !== device) return;
    this.devices.delete(device.channel.id);
    device.open = false;
    if (unlink && device.socket.user) {
      const deadline = setTimeout(() => device.socket.end(undefined), 5_000);
      deadline.unref();
      void device.socket
        .logout()
        .catch(() => {})
        .finally(() => {
          clearTimeout(deadline);
          device.socket.end(undefined);
        });
    } else device.socket.end(undefined);
  }

  async tick(signal: AbortSignal) {
    for (const device of this.devices.values()) {
      const [renewed] = await this.store.db
        .update(channelConnections)
        .set({ leaseUntil: Date.now() + leaseMs })
        .where(and(this.owns(device.channel, device.state.generation), sqlEnabled(device.channel)))
        .returning({ id: channelConnections.channelId });
      if (!renewed) {
        const [state] = await this.store.db
          .select()
          .from(channelConnections)
          .where(this.scope(device.channel));
        this.disconnect(device, !state?.desired);
      } else if (!device.open && device.deadline <= Date.now()) {
        this.disconnect(device, false);
        await this.failed(
          device.channel,
          device.state.generation,
          'WhatsApp did not respond in time.',
        );
      }
    }
    if (signal.aborted) return;
    const candidates = await this.store.db
      .select({ channel: channels })
      .from(channelConnections)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelConnections.channelId),
          eq(channels.tenantId, channelConnections.tenantId),
          eq(channels.profileId, channelConnections.profileId),
          eq(channels.enabled, true),
          isNull(channels.revokedAt),
        ),
      )
      .where(and(eq(channelConnections.desired, true), this.vacant()))
      .limit(32);
    for (const { channel } of candidates) {
      if (signal.aborted || this.devices.has(channel.id) || this.starts.has(channel.id)) continue;
      const [claimed] = await this.store.db
        .update(channelConnections)
        .set({
          owner: this.owner,
          leaseUntil: Date.now() + leaseMs,
          status: 'connecting',
          updatedAt: new Date(),
          retryAt: null,
          error: null,
          qr: null,
          qrExpiresAt: null,
        })
        .where(and(this.scope(channel), eq(channelConnections.desired, true), this.vacant()))
        .returning();
      if (!claimed) continue;
      this.starts.add(channel.id);
      try {
        await this.start(channel, claimed, signal);
      } catch (error) {
        if (!signal.aborted)
          await this.failed(
            channel,
            claimed.generation,
            'Could not start WhatsApp.',
            statusCode(error),
          );
      } finally {
        this.starts.delete(channel.id);
      }
    }
  }

  private vacant() {
    const now = Date.now();
    return and(
      or(isNull(channelConnections.leaseUntil), lt(channelConnections.leaseUntil, now)),
      or(isNull(channelConnections.retryAt), lte(channelConnections.retryAt, now)),
    );
  }

  connectedIds() {
    return [...this.devices.keys()].filter((id) => this.connected(id));
  }

  async photoUrl(id: string, address: string) {
    const device = this.devices.get(id);
    if (!device?.open) throw new ChannelError(503, 'The WhatsApp device is unavailable.');
    try {
      return await device.socket.profilePictureUrl(address, 'preview', 5000);
    } catch (error) {
      const code = statusCode(error);
      if (code === 401 || code === 403 || code === 404) return undefined;
      throw error;
    }
  }

  async personalAliases(channel: ChannelRow, chats: string[]) {
    const mapping = this.devices.get(channel.id)?.socket.signalRepository?.lidMapping;
    if (!channel.personal || !mapping) return [];
    const lids = chats.filter((chat) => chat.endsWith('@lid'));
    const phones = chats.filter((chat) => chat.endsWith('@s.whatsapp.net'));
    const [fromLid, fromPhone] = await Promise.all([
      lids.length ? mapping.getPNsForLIDs(lids).catch(() => null) : null,
      phones.length ? mapping.getLIDsForPNs(phones, { useUSync: false }).catch(() => null) : null,
    ]);
    return [...(fromLid ?? []), ...(fromPhone ?? [])];
  }

  connected(id: string): boolean {
    return this.devices.get(id)?.open === true;
  }

  typing(channel: ChannelRow, address: string, generation: number, signal: AbortSignal) {
    const device = this.devices.get(channel.id);
    if (!device?.open || device.state.generation !== generation) return;
    const current = () => device.open && this.devices.get(channel.id) === device;
    let started = false;
    maintainTyping(
      signal,
      async () => {
        const [owned] = await this.store.db
          .select({ id: channelConnections.channelId })
          .from(channelConnections)
          .where(this.owns(channel, generation));
        if (!owned || signal.aborted || !current()) return;
        started = true;
        await device.socket.sendPresenceUpdate('composing', address);
      },
      async () => {
        if (started && current()) await device.socket.sendPresenceUpdate('paused', address);
      },
    );
  }

  async modifyPersonalChat(
    channel: ChannelRow,
    address: string,
    modification: ChatModification,
    signal: AbortSignal,
  ) {
    const device = this.devices.get(channel.id);
    if (!channel.personal || !device?.open)
      throw new ChannelError(503, 'The WhatsApp device is unavailable.');
    const fence = this.owns(channel, device.state.generation);
    const [owned] = await this.store.db
      .select({ id: channelConnections.channelId })
      .from(channelConnections)
      .where(fence);
    if (!owned || !device.open || this.devices.get(channel.id) !== device)
      throw new ChannelError(503, 'The WhatsApp device is unavailable.');
    signal.throwIfAborted();
    await device.socket.chatModify(modification, address);
    return fence;
  }

  async send(
    channel: ChannelRow,
    address: string,
    content: AnyMessageContent,
    signal: AbortSignal,
  ): Promise<string | null> {
    const device = this.devices.get(channel.id);
    if (!device?.open) throw new ChannelError(503, 'The WhatsApp device is unavailable.');
    const [owned] = await this.store.db
      .select({ id: channelConnections.channelId })
      .from(channelConnections)
      .where(this.owns(channel, device.state.generation));
    if (!owned) throw new ChannelError(503, 'The WhatsApp device is unavailable.');
    signal.throwIfAborted();
    const message = await device.socket.sendMessage(address, content);
    return message?.key.id ?? null;
  }

  async stop() {
    const devices = [...this.devices.values()];
    for (const device of devices) this.disconnect(device, false);
    await Promise.allSettled(
      devices.map(async ({ channel, state, writes }) => {
        await writes;
        await this.status(channel, state.generation, {
          owner: null,
          leaseUntil: null,
          status: 'connecting',
        });
      }),
    );
  }
}

function sqlEnabled(channel: ChannelRow) {
  return sql`EXISTS (SELECT 1 FROM ${channels} WHERE ${scopedChannel(channelScope(channel), channel.personal)} AND ${channels.enabled})`;
}
