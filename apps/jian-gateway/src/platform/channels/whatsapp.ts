import { randomUUID } from 'node:crypto';
import type {
  AuthenticationCreds,
  AuthenticationState,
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

type Baileys = typeof import('baileys');
type Connection = typeof channelConnections.$inferSelect;
type Pairing = {
  channel: ChannelRow;
  state: Connection;
  socket: WASocket;
  open: boolean;
  writes: Promise<void>;
};
type SavedAuth = { creds: AuthenticationCreds; keys: Record<string, Record<string, unknown>> };
const socketLogger = pino({ level: 'silent' });
const leaseMs = 18_000;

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

function incoming(message: WAMessage, socket: WASocket, lib: Baileys): Incoming | null {
  if (message.key.fromMe) return null;
  const address = identity(message.key.remoteJid, lib);
  if (!address || !message.key.id) return null;
  const group = address.endsWith('@g.us');
  const actor = group ? identity(message.key.participant, lib) : address;
  if (!actor) return null;
  const content = lib.normalizeMessageContent(message.message);
  const text = content?.conversation ?? content?.extendedTextMessage?.text;
  if (!text?.trim()) return null;
  const context = content?.extendedTextMessage?.contextInfo;
  const accounts = [identity(socket.user?.id, lib), identity(socket.user?.lid, lib)].filter(
    (id): id is string => Boolean(id),
  );
  const addressed =
    !group ||
    [context?.participant, ...(context?.mentionedJid ?? [])].some((jid) =>
      accounts.includes(identity(jid, lib) ?? ''),
    );
  return {
    id: `${address}:${message.key.id}`,
    address,
    actor,
    scope: group ? 'group' : 'direct',
    addressed,
    text: text.trim().slice(0, 16000),
    title: group ? undefined : message.pushName?.slice(0, 200),
  };
}

export class WhatsAppChannels {
  private readonly owner = randomUUID();
  private readonly devices = new Map<string, Pairing>();
  private readonly starts = new Set<string>();

  constructor(
    private readonly store: ChannelStore,
    private readonly keyring: MasterKeyring,
    private readonly logger: Logger,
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
    return JSON.parse(
      this.keyring
        .decryptCredential(channel.tenantId, this.authName(channel), row.chunks as CipherEnvelope)
        .toString('utf8'),
      lib.BufferJSON.reviver,
    ) as SavedAuth;
  }

  private async saveAuth(channel: ChannelRow, generation: number, auth: SavedAuth, lib: Baileys) {
    const chunks = this.keyring.encryptCredential(
      channel.tenantId,
      this.authName(channel),
      JSON.stringify(auth, lib.BufferJSON.replacer),
    );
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

  private async start(channel: ChannelRow, state: Connection, signal: AbortSignal) {
    const lib = await import('baileys');
    signal.throwIfAborted();
    const saved = await this.loadAuth(channel, lib);
    let device: Pairing;
    const write = () => {
      device.writes = device.writes.then(() =>
        this.saveAuth(channel, state.generation, saved, lib),
      );
      void device.writes.catch(() => {
        this.disconnect(device, false);
        this.logger.warn('Could not persist linked device credentials', { channelId: channel.id });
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
      shouldSyncHistoryMessage: () => false,
    });
    device = { channel, state, socket, open: false, writes: Promise.resolve() };
    this.devices.set(channel.id, device);
    socket.ev.on('creds.update', (update) => {
      Object.assign(saved.creds, update);
      if (this.devices.get(channel.id) === device) void write().catch(() => {});
    });
    socket.ev.on('connection.update', (event) => {
      if (this.devices.get(channel.id) !== device) return;
      void (async () => {
        if (event.qr) {
          const qr = await QRCode.toDataURL(event.qr, { margin: 2, width: 320 });
          await this.status(channel, state.generation, {
            status: 'qr',
            qr: this.store.encryptPairingCode(channel, state.generation, qr),
            qrExpiresAt: Date.now() + 55_000,
          });
        } else if (event.connection === 'open') {
          await write();
          const accountId = identity(socket.user?.id, lib) ?? null;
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
            await this.store.db
              .update(channels)
              .set({ address: accountId })
              .where(scopedChannel(channelScope(channel)));
          }
        } else if (event.connection === 'close') {
          this.devices.delete(channel.id);
          await device.writes.catch(() => {});
          const loggedOut =
            statusCode(event.lastDisconnect?.error) === lib.DisconnectReason.loggedOut;
          if (loggedOut) {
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
          } else {
            await this.status(channel, state.generation, {
              status: 'connecting',
              owner: null,
              leaseUntil: null,
              qr: null,
              qrExpiresAt: null,
              retryAt: Date.now() + 2_000,
            });
          }
        }
      })().catch(() => {
        this.disconnect(device, false);
        this.logger.warn('Linked device update failed', { channelId: channel.id });
      });
    });
    socket.ev.on('messages.upsert', ({ messages }) => {
      if (this.devices.get(channel.id) !== device) return;
      void (async () => {
        for (const message of messages) {
          if (signal.aborted || this.devices.get(channel.id) !== device) return;
          const normalized = incoming(message, socket, lib);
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
      } catch {
        await this.status(channel, claimed.generation, {
          status: 'error',
          leaseUntil: null,
          owner: null,
          retryAt: Date.now() + 45_000,
          error: 'Could not start the linked device.',
        }).catch(() => {});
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

  connected(id: string): boolean {
    return this.devices.get(id)?.open === true;
  }

  async send(
    channel: ChannelRow,
    address: string,
    text: string,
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
    const message = await device.socket.sendMessage(address, { text });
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
  return sql`EXISTS (SELECT 1 FROM ${channels} WHERE ${scopedChannel(channelScope(channel))} AND ${channels.enabled})`;
}
