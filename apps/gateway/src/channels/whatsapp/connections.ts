import { createHash, randomUUID } from 'node:crypto';
import type { InlineMedia } from '@jian/contracts';
import { assertFound, GatewayError } from '../../core/errors.js';
import type { SecretBox } from '../../security/crypto.js';
import type { Queryable, Store } from '../../storage/database.js';
import type { DeliveryOutcome, IncomingMessage, OutgoingMessage } from '../channel.js';
import { fillWhatsAppName } from '../contacts.js';
import { channelLog } from '../logging.js';
import {
  findChannel,
  findContactByIdentity,
  setChannelAddress,
  unnamedDirectContacts,
} from '../repository.js';
import { InboxRetries } from './inbox-retries.js';
import {
  claimConnection,
  countPendingInbox,
  findConnection,
  findInboxItem,
  inboxItemExists,
  insertInboxItem,
  listConnections,
  listConnectionsOwnedBy,
  listPendingInboxIds,
  readAuthChunks,
  readOwned,
  releaseConnection,
  settleInboxItem,
  updateOwned,
  writeAuthChunks,
  writeConnection,
} from './repository.js';
import type {
  ConnectionRecord,
  DeviceFactory,
  DeviceSessionStore,
  InboxAddress,
  LinkedDevice,
} from './types.js';
import { DEVICE_SEND_TIMEOUT_MS } from './types.js';

const LEASE_MS = 30_000;
const QR_LIFETIME_MS = 45_000;
const AUTH_CHUNK_BYTES = 512 * 1024;
const INBOX_CAPACITY = 1000;
/** Whole inbox items one pass reads, one at a time: each can carry 21 MB of attachments. */
const INBOX_READS_PER_TICK = 20;
export const MAX_DEVICE_SESSION_BYTES = 64 * 1024 * 1024;

type Receiver = (id: string, input: IncomingMessage, generation: number) => Promise<unknown>;
type LocalDevice = { device: LinkedDevice; generation: number; fence: number };

/** Database leases keep API replicas independent from the worker that owns the device socket. */
export class WhatsAppConnections {
  private readonly owner = randomUUID();
  private readonly devices = new Map<string, LocalDevice>();
  private timer?: ReturnType<typeof setTimeout>;
  private pending: Promise<void> = Promise.resolve();
  private stopped = false;
  private readonly retries: InboxRetries;

  constructor(
    private readonly store: Store,
    private readonly box: SecretBox,
    private readonly factory: DeviceFactory,
    private readonly clock = Date.now,
  ) {
    this.retries = new InboxRetries(clock);
  }

  private now() {
    return new Date(this.clock()).toISOString();
  }

  private async binding(profileId: string, id: string, reader: Queryable = this.store.db) {
    const value = await findChannel(reader, id);
    const channel = assertFound(value?.profileId === profileId ? value : null, 'Channel');

    if (channel.type !== 'whatsapp' || channel.revokedAt) {
      throw new GatewayError(409, 'WhatsApp channel unavailable');
    }

    return channel;
  }

  async connect(profileId: string, id: string) {
    await this.binding(profileId, id);

    await this.store.transaction(profileId, async (tx) => {
      const current = await findConnection(tx, id);

      if (current?.desired) {
        return;
      }

      await writeConnection(tx, {
        id,
        profileId,
        desired: true,
        generation: current?.generation ?? 1,
        fence: (current?.fence ?? 0) + 1,
        status: 'connecting',
        sessionSavedAt: current?.sessionSavedAt,
        accountId: current?.accountId,
        updatedAt: this.now(),
      });
    });

    return this.status(profileId, id);
  }

  async disconnect(profileId: string, id: string) {
    await this.binding(profileId, id);

    await this.store.transaction(profileId, async (tx) => {
      const current = await findConnection(tx, id);

      // Incrementing the generation fences every callback and backup from the old device.
      await writeConnection(tx, {
        id,
        profileId,
        desired: false,
        generation: (current?.generation ?? 0) + 1,
        status: 'disconnected',
        updatedAt: this.now(),
      });
      await writeAuthChunks(tx, id, profileId, [], new Date(this.clock()));
    });

    return this.status(profileId, id);
  }

  async status(profileId: string, id: string) {
    await this.binding(profileId, id);
    const current = await findConnection(this.store.db, id);
    const stale = current?.desired && (current.leaseUntil ?? 0) <= this.clock();

    return {
      channelId: id,
      status: stale ? ('connecting' as const) : (current?.status ?? ('disconnected' as const)),
      accountId: current?.accountId,
      sessionSavedAt: current?.sessionSavedAt,
      updatedAt: current?.updatedAt ?? this.now(),
      error: current?.error,
    };
  }

  async qr(profileId: string, id: string) {
    await this.binding(profileId, id);
    const current = await findConnection(this.store.db, id);

    if (
      !current?.desired ||
      current.status !== 'qr' ||
      !current.qr ||
      (current.leaseUntil ?? 0) <= this.clock() ||
      (current.qrExpiresAt ?? 0) <= this.clock()
    ) {
      throw new GatewayError(409, 'No valid QR code is available');
    }

    return {
      qr: this.box.decrypt(current.qr, `jian:whatsapp:qr:${profileId}:${id}`),
      expiresAt: new Date(current.qrExpiresAt as number).toISOString(),
    };
  }

  /** Reading before a write that has no ownership predicate of its own. */
  private async owned(tx: Queryable, record: ConnectionRecord) {
    const current = await readOwned(tx, record, this.owner, this.clock());

    return assertOwned(current);
  }

  private async update(record: ConnectionRecord, patch: Partial<ConnectionRecord>) {
    await this.store.transaction(record.profileId, async (tx) => {
      assertOwned(
        await updateOwned(tx, record, this.owner, this.clock(), {
          ...patch,
          updatedAt: this.now(),
        }),
      );
    });
  }

  private sessionStore(record: ConnectionRecord): DeviceSessionStore {
    const aad = (index: number, total: number) =>
      `jian:whatsapp:auth:${record.profileId}:${record.id}:${index}:${total}`;

    return {
      load: () =>
        this.store.transaction(record.profileId, async (tx) => {
          await this.owned(tx, record);
          const chunks = await readAuthChunks(tx, record.id);

          if (!chunks?.length) {
            return undefined;
          }

          return Buffer.concat(
            chunks.map((chunk, index) =>
              Buffer.from(this.box.decrypt(chunk, aad(index, chunks.length)), 'base64'),
            ),
          );
        }),
      save: async (data) => {
        if (!data.length || data.length > MAX_DEVICE_SESSION_BYTES) {
          throw new Error('Invalid device session size');
        }

        const total = Math.ceil(data.length / AUTH_CHUNK_BYTES);
        const chunks = Array.from({ length: total }, (_, index) =>
          this.box.encrypt(
            data
              .subarray(index * AUTH_CHUNK_BYTES, (index + 1) * AUTH_CHUNK_BYTES)
              .toString('base64'),
            aad(index, total),
          ),
        );

        await this.store.transaction(record.profileId, async (tx) => {
          const current = await this.owned(tx, record);

          await writeAuthChunks(tx, record.id, record.profileId, chunks, new Date(this.clock()));
          assertOwned(
            await updateOwned(tx, current, this.owner, this.clock(), {
              sessionSavedAt: this.now(),
              updatedAt: this.now(),
            }),
          );
        });
      },
      clear: () =>
        this.store.transaction(record.profileId, async (tx) => {
          await this.owned(tx, record);
          await writeAuthChunks(tx, record.id, record.profileId, [], new Date(this.clock()));
        }),
    };
  }

  /**
   * What the inbox makes of a message: already there, arrived while paused, or new. Read under
   * the profile lock by both the look before a download and the write after it. A paused message
   * is not kept, and a full inbox refuses a new one.
   */
  private async inboxState(tx: Queryable, record: ConnectionRecord, message: InboxAddress) {
    await this.owned(tx, record);
    const channel = assertFound(await findChannel(tx, record.id), 'Channel');
    const contact = await findContactByIdentity(
      tx,
      record.id,
      message.chatId,
      message.scope === 'group' ? message.chatId : message.actorId,
    );
    const paused = !channel.enabled || contact?.aiEnabled === false;
    const id = createHash('sha256')
      .update(JSON.stringify([record.id, message.requestKey]))
      .digest('hex');

    if (await inboxItemExists(tx, id)) return { id, state: 'seen' as const };

    if (!paused && (await countPendingInbox(tx, record.id)) >= INBOX_CAPACITY) {
      throw new Error('WhatsApp inbox capacity reached');
    }

    return { id, state: paused ? ('paused' as const) : ('new' as const) };
  }

  /** The row of a message received while paused: enough to dedupe it, and nothing it said. */
  private discarded(record: ConnectionRecord, id: string, message: InboxAddress) {
    return {
      id,
      profileId: record.profileId,
      channelId: record.id,
      generation: record.generation,
      message: {
        actorId: message.actorId,
        chatId: message.chatId,
        requestKey: message.requestKey,
        text: '',
        scope: message.scope,
        mentions: [],
      },
      status: 'discarded' as const,
      receivedAt: this.now(),
    };
  }

  /** Decided before a download, so a repeat, a paused chat or a full inbox costs no bytes. */
  private async admit(record: ConnectionRecord, message: InboxAddress) {
    return this.store.transaction(record.profileId, async (tx) => {
      const { id, state } = await this.inboxState(tx, record, message);

      if (state === 'paused') await insertInboxItem(tx, this.discarded(record, id, message));

      return state === 'new';
    });
  }

  private async enqueue(record: ConnectionRecord, message: IncomingMessage) {
    await this.store.transaction(record.profileId, async (tx) => {
      // Preserve deduplication, but never retain messages received while automation is paused.
      const { id, state } = await this.inboxState(tx, record, message);

      if (state === 'seen') return;

      await insertInboxItem(
        tx,
        state === 'paused'
          ? this.discarded(record, id, message)
          : {
              id,
              profileId: record.profileId,
              channelId: record.id,
              generation: record.generation,
              message,
              status: 'pending',
              receivedAt: this.now(),
            },
      );
    });
  }

  private async open(record: ConnectionRecord) {
    const device = await this.factory(record.id, this.sessionStore(record), {
      qr: (value) =>
        this.update(record, {
          status: 'qr',
          qr: this.box.encrypt(value, `jian:whatsapp:qr:${record.profileId}:${record.id}`),
          qrExpiresAt: this.clock() + QR_LIFETIME_MS,
        }),
      ready: async (accountId) => {
        await this.store.transaction(record.profileId, async (tx) => {
          const current = await this.owned(tx, record);

          // A different phone requires an explicit disconnect, which invalidates queued replies.
          if (current.accountId && current.accountId !== accountId) {
            throw new GatewayError(409, 'Disconnect before linking a different WhatsApp account');
          }

          assertOwned(
            await updateOwned(tx, current, this.owner, this.clock(), {
              status: 'connected',
              accountId,
              qr: undefined,
              qrExpiresAt: undefined,
              error: undefined,
              updatedAt: this.now(),
            }),
          );

          // The paired account is also the address this profile speaks as in a room, which is
          // how the other agents of this installation recognise its messages as an agent's.
          const channel = await findChannel(tx, record.id);

          if (channel && channel.address !== accountId) {
            await setChannelAddress(tx, record.id, accountId);
          }
        });
      },
      disconnected: async (loggedOut) => {
        if (loggedOut) {
          await this.sessionStore(record).clear();
        }

        await this.update(record, {
          desired: !loggedOut,
          retryAt: this.clock() + 5000,
          generation: loggedOut ? record.generation + 1 : record.generation,
          status: loggedOut ? 'disconnected' : 'connecting',
          owner: undefined,
          leaseUntil: 0,
          qr: undefined,
          qrExpiresAt: undefined,
          ...(loggedOut ? { sessionSavedAt: undefined, accountId: undefined } : {}),
        });
      },
      message: (message) => this.enqueue(record, message),
      admit: (message) => this.admit(record, message),
      failed: () =>
        this.update(record, {
          desired: false,
          status: 'error',
          qr: undefined,
          qrExpiresAt: undefined,
          error:
            'WhatsApp connection failed. Check the worker configuration and network, then reconnect.',
        }),
    });

    this.devices.set(record.id, {
      device,
      generation: record.generation,
      fence: record.fence ?? 0,
    });
    void device.start().catch(async () => {
      await this.update(record, {
        desired: false,
        status: 'error',
        qr: undefined,
        qrExpiresAt: undefined,
        error:
          'WhatsApp connection failed. Check the worker configuration and network, then reconnect.',
      }).catch(() => {});
    });
  }

  async tick(receive: Receiver) {
    const records = await listConnections(this.store.db, 1000);
    const live = new Set(records.map((record) => record.id));
    this.retries.keepChannels(live);

    // Deleting a profile cascades its channel and this row away in one transaction, with no
    // chance to mark `desired: false` where this worker could see it first — the row is simply
    // gone on the next poll. A device this worker still holds for an id that vanished from the
    // table has exactly the same one requirement any other stop does: `stop()` before this tick
    // ends. Snapshotting the ids first means a device opened by this same tick, after the
    // `records` read, is never mistaken for one whose row disappeared.
    for (const [channelId, local] of [...this.devices]) {
      if (!live.has(channelId)) {
        this.devices.delete(channelId);
        await local.device.stop(true).catch(() => {});
      }
    }

    for (const record of records) {
      const channel = await findChannel(this.store.db, record.id);
      const local = this.devices.get(record.id);
      const lostOwnership = record.owner !== this.owner || (record.leaseUntil ?? 0) <= this.clock();

      if (
        local &&
        (!record.desired ||
          channel?.revokedAt ||
          record.generation !== local.generation ||
          record.fence !== local.fence ||
          lostOwnership)
      ) {
        this.devices.delete(record.id);
        await local.device
          .stop(!record.desired || !!channel?.revokedAt || record.generation !== local.generation)
          .catch(() => {});
      }

      if (
        this.stopped ||
        !record.desired ||
        !channel ||
        channel.revokedAt ||
        (record.retryAt ?? 0) > this.clock()
      ) {
        continue;
      }

      // One statement decides and takes the device: the reservation is granted when it is
      // already this worker's or has run out, so nothing can be read, judged and written over.
      const claimed = await this.store.transaction(record.profileId, (tx) =>
        claimConnection(
          tx,
          record.id,
          this.owner,
          this.clock(),
          LEASE_MS,
          this.devices.has(record.id),
        ),
      );

      if (!claimed) {
        continue;
      }

      if (!this.devices.has(record.id)) {
        await this.open(claimed).catch(async () => {
          await this.update(claimed, {
            desired: false,
            status: 'error',
            error: 'Unable to start the WhatsApp device.',
          }).catch(() => {});
        });
      }

      await this.drainInbox(claimed, receive);
      const names = this.devices.get(claimed.id)?.device.names;
      if (channel.enabled && names?.changed.size) {
        // A failed directory refresh must not block the other devices' inboxes.
        await this.syncNames(claimed, names.changed).catch((error) =>
          channelLog('whatsapp.contacts.failed', { channelId: claimed.id }, error),
        );
      }
    }
  }

  private async syncNames(claimed: ConnectionRecord, changed: Map<string, string>) {
    // Bound each pass under the profile lock. A later notification may arrive while
    // this batch commits, so acknowledge only the names we actually checked.
    const batch = new Map<string, string>();
    for (const [id, name] of changed) {
      batch.set(id, name);
      if (batch.size === 200) break;
    }
    await this.store.transaction(claimed.profileId, async (tx) => {
      await this.owned(tx, claimed);
      const unnamed = await unnamedDirectContacts(tx, claimed.id, [...batch.keys()]);
      for (const contact of unnamed) {
        const name = batch.get(contact.actorId);
        if (name) await fillWhatsAppName(tx, this.clock, contact, name);
      }
    });
    for (const [id, name] of batch) {
      if (changed.get(id) === name) changed.delete(id);
    }
  }

  /**
   * Hands what waits to the channel, in order within each chat. A message that fails stays and
   * holds back only the later messages of its chat, so one that can never go through costs its
   * own conversation and says so in the log, while every other chat is read as usual.
   */
  private async drainInbox(claimed: ConnectionRecord, receive: Receiver) {
    const ids = await listPendingInboxIds(this.store.db, claimed.id, INBOX_CAPACITY);
    this.retries.keep(claimed.id, ids);
    const heldBack = new Set<string>();
    let read = 0;

    for (const id of ids) {
      if (this.stopped || read >= INBOX_READS_PER_TICK) return;

      const known = this.retries.chatOf(id);
      if (known !== undefined && (heldBack.has(known) || this.retries.waiting(id))) {
        heldBack.add(known);
        continue;
      }

      read += 1;
      const item = await findInboxItem(this.store.db, id);
      if (item?.status !== 'pending') continue;

      const chat = item.message.chatId;
      if (heldBack.has(chat)) {
        this.retries.behind(id, claimed.id, chat);
        continue;
      }

      // Without the device nothing may be settled: whoever holds it now reads this item.
      try {
        await this.store.transaction(claimed.profileId, (tx) => this.owned(tx, claimed));
      } catch {
        return;
      }

      let status: 'submitted' | 'discarded' = 'submitted';

      if (item.generation !== claimed.generation) {
        status = 'discarded';
      } else {
        try {
          // Contact updates may arrive between enqueue and delivery.
          if (item.message.scope === 'direct' && !item.message.displayName) {
            const name = this.devices.get(claimed.id)?.device.names?.get(item.message.actorId);
            if (name) item.message.displayName = name;
          }
          await receive(claimed.id, item.message, claimed.generation);
        } catch (error) {
          if (error instanceof GatewayError && [400, 403, 404].includes(error.statusCode)) {
            status = 'discarded';
          } else {
            heldBack.add(chat);
            const busy = error instanceof GatewayError && [409, 429].includes(error.statusCode);
            const { attempts, told } = this.retries.failed(id, claimed.id, chat, busy);
            if (told) {
              channelLog(
                'whatsapp.inbox.failed',
                { channelId: claimed.id, inboxId: id, attempts },
                error,
              );
            }
            continue;
          }
        }
      }

      await this.store.transaction(claimed.profileId, async (tx) => {
        await this.owned(tx, claimed);
        await settleInboxItem(tx, item, status);
      });
      this.retries.passed(id);
    }
  }

  async canSend(id: string, generation?: number) {
    const current = await findConnection(this.store.db, id);
    const local = this.devices.get(id);

    return !!(
      current?.desired &&
      current.status === 'connected' &&
      (generation === undefined || current.generation === generation) &&
      current.owner === this.owner &&
      // Leave enough ownership time for the bounded network attempt.
      (current.leaseUntil ?? 0) > this.clock() + DEVICE_SEND_TIMEOUT_MS &&
      local?.generation === current.generation &&
      local.fence === current.fence
    );
  }

  async send(
    id: string,
    message: OutgoingMessage,
    signal: AbortSignal,
    generation?: number,
  ): Promise<DeliveryOutcome> {
    const remoteMessageIds: string[] = [];
    let attempted = false;

    try {
      if (message.reaction) {
        signal.throwIfAborted();
        if (!(await this.canSend(id, generation))) return { status: 'pending', remoteMessageIds };
        const local = assertFound(this.devices.get(id), 'Device');
        if (!local.device.react)
          return { status: 'failed', remoteMessageIds, error: 'Device reactions are unavailable' };
        attempted = true;
        await local.device.react(message.chatId, message.reaction, signal);
        return { status: 'sent', remoteMessageIds };
      }
      if (message.media) {
        signal.throwIfAborted();
        if (!(await this.canSend(id, generation))) return { status: 'failed', remoteMessageIds };
        const local = assertFound(this.devices.get(id), 'Device');
        attempted = true;
        remoteMessageIds.push(
          await local.device.send(
            message.chatId,
            message.text,
            signal,
            message.media,
            message.people,
          ),
        );
        return { status: 'sent', remoteMessageIds };
      }
      const characters = Array.from(message.text);

      for (let offset = 0; offset < characters.length; offset += 4000) {
        signal.throwIfAborted();

        if (!(await this.canSend(id, generation))) {
          return { status: attempted ? 'unknown' : 'failed', remoteMessageIds };
        }

        const local = assertFound(this.devices.get(id), 'Device');
        attempted = true;
        remoteMessageIds.push(
          await local.device.send(
            message.chatId,
            characters.slice(offset, offset + 4000).join(''),
            signal,
            undefined,
            message.people,
          ),
        );
      }

      return { status: 'sent', remoteMessageIds };
    } catch {
      // A timeout can follow a successful remote write. Never replay an uncertain message.
      return { status: attempted ? 'unknown' : 'failed', remoteMessageIds };
    }
  }

  /**
   * Only the process holding a paired device can change its picture; anywhere else, or before
   * pairing, the answer is "not now" and the channel tries again later.
   */
  async setPicture(id: string, picture: InlineMedia | null): Promise<boolean> {
    const local = this.devices.get(id);

    if (!local?.device.setPicture || !(await this.canSend(id))) {
      return false;
    }

    await local.device.setPicture(picture);

    return true;
  }

  /** Only the process holding the device can ask; anywhere else there is simply no picture. */
  async avatar(id: string, chatId: string): Promise<InlineMedia | undefined> {
    const local = this.devices.get(id);

    return local?.device.avatar?.(chatId).catch(() => undefined);
  }

  async typing(id: string, chatId: string, generation?: number): Promise<void> {
    if (!(await this.canSend(id, generation))) {
      return;
    }

    await this.devices
      .get(id)
      ?.device.typing(chatId)
      .catch(() => undefined);
  }

  start(receive: Receiver) {
    const poll = async () => {
      if (this.stopped) return;
      this.pending = this.tick(receive).catch((error) =>
        channelLog('whatsapp.worker.failed', {}, error),
      );
      await this.pending;

      if (!this.stopped) {
        this.timer = setTimeout(poll, 2000);
        this.timer.unref();
      }
    };

    void poll();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.pending;
    await Promise.allSettled([...this.devices.values()].map((local) => local.device.stop(false)));
    this.devices.clear();

    const records = await listConnectionsOwnedBy(this.store.db, this.owner, 1000);

    for (const record of records) {
      await this.store.transaction(record.profileId, (tx) =>
        releaseConnection(tx, record.id, this.owner, record.desired ? 'connecting' : record.status),
      );
    }
  }
}

/** Losing the device mid-write is the same answer everywhere: the write does not land. */
function assertOwned(record: ConnectionRecord | null): ConnectionRecord {
  if (!record) {
    throw new GatewayError(409, 'Device ownership expired');
  }

  return record;
}
