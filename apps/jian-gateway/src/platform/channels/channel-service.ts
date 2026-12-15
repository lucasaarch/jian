import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AgentScope,
  apiIngressSchema,
  ChannelError,
  type ChannelScope,
  type ConnectChannel,
} from '../../core/channels/channel.js';
import { type CommunicationRunner, communicationKey } from '../../core/communications/runner.js';
import type { ConversationAudio } from '../../core/media/audio.js';
import type { Logger } from '../../core/ports/index.js';
import { type RuntimeTool, toolInputSchema } from '../../core/runtime/runtime-tools.js';
import type { JianDatabase } from '../database/postgres-database.js';
import { channelInbox, contacts, emailThreads, runs } from '../database/schema.js';
import type { MasterKeyring } from '../security/master-keyring.js';
import { clearExpiredBrowserRequests } from './channel-browser.js';
import { ChannelQueue } from './channel-queue.js';
import {
  agentScope,
  type ChannelRow,
  ChannelStore,
  channelScope,
  hashChannelToken,
  publicChannel,
  publicContact,
  stableId,
} from './channel-store.js';
import { refreshContactAvatars } from './contact-avatars.js';
import { claimContact } from './contact-lease.js';
import { type PersonalToolFiles, PersonalWhatsApp } from './personal-whatsapp.js';
import { maintainTyping } from './typing.js';
import {
  type ChannelCredentials,
  equalSecret,
  single,
  telegramIncoming,
  WebChannelTransports,
} from './web-transports.js';
import { WhatsAppChannels } from './whatsapp.js';
import { receiveWhatsAppMedia, whatsappContent } from './whatsapp-media.js';

const tokenPrefix = 'jian_chan_';
const contactRequest = z.strictObject({
  channelId: z.uuid(),
  address: z.string().trim().min(1).max(254),
  name: z.string().trim().min(1).max(200).optional(),
});
const contactMessage = z.strictObject({
  contactId: z.uuid(),
  text: z.string().trim().min(1).max(16000),
  requestId: z.uuid().optional(),
});
type Headers = Readonly<Record<string, string | string[] | undefined>>;

export class ChannelService {
  readonly store: ChannelStore;
  private readonly queue: ChannelQueue;
  private readonly whatsapp: WhatsAppChannels;
  private worker?: AbortController;
  private intervals: ReturnType<typeof setInterval>[] = [];
  private readonly work = new Map<string, Promise<void>>();

  readonly personalWhatsApp: PersonalWhatsApp;
  personalTools(scope: AgentScope, signal?: AbortSignal, files?: PersonalToolFiles) {
    return this.personalWhatsApp.tools(scope, this.whatsapp, signal, files);
  }

  constructor(
    database: { db: JianDatabase },
    keyring: MasterKeyring,
    private readonly runner: CommunicationRunner,
    private readonly logger: Logger,
    audio: Pick<ConversationAudio, 'transcribe'>,
    private readonly web = new WebChannelTransports(),
  ) {
    this.store = new ChannelStore({ database }, keyring);
    this.personalWhatsApp = new PersonalWhatsApp(this.store, keyring, audio, logger);
    this.whatsapp = new WhatsAppChannels(
      this.store,
      keyring,
      logger,
      this.personalWhatsApp.archive.bind(this.personalWhatsApp),
      this.personalWhatsApp.saveNames.bind(this.personalWhatsApp),
      this.personalWhatsApp.saveChats.bind(this.personalWhatsApp),
    );
    this.queue = new ChannelQueue(
      this.store,
      runner,
      logger,
      async (channel, delivery, signal) => {
        if (channel.type === 'whatsapp')
          return this.whatsapp.send(
            channel,
            delivery.chatId,
            await whatsappContent(this.store.db, delivery, signal),
            signal,
          );
        if (!delivery.notice) throw new ChannelError(400, 'A message needs text.');
        const credential = await this.store.credentials(channel);
        if (credential?.type === 'telegram') {
          const sent = z
            .object({ message_id: z.number().int() })
            .safeParse(
              await this.web.telegram(
                credential.botToken,
                'sendMessage',
                { chat_id: delivery.chatId, text: delivery.notice.slice(0, 4096) },
                signal,
              ),
            ).data;
          return sent ? String(sent.message_id) : null;
        }
        if (credential?.type === 'email' && channel.address) {
          const [thread] = await this.store.db
            .select()
            .from(emailThreads)
            .where(
              and(
                eq(emailThreads.tenantId, channel.tenantId),
                eq(emailThreads.channelId, channel.id),
                eq(emailThreads.chatId, delivery.chatId),
              ),
            );
          return this.web.sendEmail(
            credential.apiKey,
            channel.address,
            delivery.chatId,
            delivery.notice,
            delivery.id,
            thread && { subject: thread.subject, messageId: thread.messageId },
            signal,
          );
        }
        throw new ChannelError(503, 'The channel is unavailable.');
      },
      (channel) => channel.type !== 'whatsapp' || this.whatsapp.connected(channel.id),
      (channel, incoming, signal) =>
        receiveWhatsAppMedia(channel, incoming, keyring, audio, logger, signal),
      (channel, address, generation, signal) => {
        if (channel.type === 'whatsapp')
          return this.whatsapp.typing(channel, address, generation, signal);
        maintainTyping(signal, async () => {
          const credential = await this.store.credentials(channel);
          if (signal.aborted || credential?.type !== 'telegram') return;
          await this.web.telegram(
            credential.botToken,
            'sendChatAction',
            { chat_id: address, action: 'typing' },
            signal,
          );
        });
      },
    );
  }

  start() {
    if (this.worker) return;
    this.worker = new AbortController();
    const signal = this.worker.signal;
    const loop = (name: string, operation: () => Promise<void>, delay: number) => {
      const tick = () => {
        if (signal.aborted || this.work.has(name)) return;
        const task = operation()
          .catch(() => {
            if (!signal.aborted)
              this.logger.warn('A channel worker operation failed', { operation: name });
          })
          .finally(() => this.work.delete(name));
        this.work.set(name, task);
      };
      tick();
      const timer = setInterval(tick, delay);
      timer.unref();
      this.intervals.push(timer);
    };
    loop('browser-cleanup', () => clearExpiredBrowserRequests(this.store.db), 60000);
    loop('avatars', () => refreshContactAvatars(this.store, this.whatsapp, this.web, signal), 5000);
    loop('pairing', () => this.whatsapp.tick(signal), 2_000);
    loop('inbox', () => this.queue.processInbox(signal), 1_000);
    loop('deliveries', () => this.queue.processDeliveries(signal), 1_000);
  }

  async stop() {
    this.worker?.abort();
    for (const timer of this.intervals) clearInterval(timer);
    await Promise.allSettled(this.work.values());
    await this.queue.drain();
    await this.whatsapp.stop();
    this.worker = undefined;
    this.intervals = [];
  }

  async connect(scope: AgentScope, input: ConnectChannel) {
    const specific = { ...scope, channelId: randomUUID() };
    const credential = randomBytes(32).toString('base64url');
    const token = input.type === 'api' ? tokenPrefix + credential : credential;
    let identity: { address: string; handle: string | null } | undefined;
    let stored: ChannelCredentials | undefined;
    if (input.type === 'telegram') {
      identity = await this.web.telegramIdentity(input.botToken);
      stored = { type: 'telegram', botToken: input.botToken, hookSecret: credential };
    }
    if (input.type === 'email') {
      identity = { address: input.address.toLowerCase(), handle: null };
      stored = {
        type: 'email',
        apiKey: input.apiKey,
        webhookSecret: input.webhookSecret,
        inboundProvider: input.inboundProvider ?? 'resend',
      };
    }
    const channel = await this.store.create(
      specific,
      input.type,
      hashChannelToken(token),
      identity,
      stored,
    );
    if (input.type === 'telegram') {
      try {
        await this.web.telegram(input.botToken, 'setWebhook', {
          url: new URL(`/hooks/telegram/${channel.id}`, input.webhookBaseUrl).href,
          secret_token: credential,
          allowed_updates: ['message'],
        });
      } catch (error) {
        await this.store.revoke(specific);
        throw error;
      }
    }
    return { channel: publicChannel(channel), ...(input.type === 'api' ? { token } : {}) };
  }

  async disconnect(scope: ChannelScope) {
    const row = await this.store.find(scope);
    const credential = await this.store.credentials(row);
    await this.store.revoke(scope);
    if (credential?.type === 'telegram') {
      await this.web
        .telegram(credential.botToken, 'deleteWebhook')
        .catch(() => this.logger.warn('Telegram webhook cleanup failed', { channelId: row.id }));
    }
  }

  async apiChannel(headers: Headers): Promise<ChannelRow> {
    const token = single(headers.authorization)?.match(
      /^Bearer (jian_chan_[A-Za-z0-9_-]{43})$/i,
    )?.[1];
    const channel = token ? await this.store.apiToken(token) : undefined;
    if (!channel) throw new ChannelError(401, 'Invalid API key.');
    return channel;
  }

  async webhook(type: 'api' | 'telegram' | 'email', id: string, body: unknown, headers: Headers) {
    const channel = await this.store.ingress(id, type);
    if (!channel) throw new ChannelError(404, 'Channel not found.');
    if (type === 'api') {
      const authenticated = await this.apiChannel(headers);
      if (authenticated.id !== channel.id) throw new ChannelError(401, 'Invalid API key.');
      const value = apiIngressSchema.safeParse(body).data;
      if (!value) throw new ChannelError(400, 'Invalid channel message.');
      await this.store.accept(channel, {
        ...value,
        address: `${value.scope}:${value.address}`.slice(0, 320),
        actor: value.scope === 'direct' ? value.address : (value.actor ?? value.address),
        addressed:
          value.scope === 'direct' || value.mentioned === true || value.replyToAgent === true,
      });
    } else {
      const credential = await this.store.credentials(channel);
      if (credential?.type === 'telegram' && type === 'telegram') {
        if (!equalSecret(single(headers['x-telegram-bot-api-secret-token']), credential.hookSecret))
          throw new ChannelError(401, 'Invalid webhook token.');
        const incoming = telegramIncoming(body, channel.address, channel.handle);
        if (incoming) await this.store.accept(channel, incoming);
      } else if (
        credential?.type === 'email' &&
        type === 'email' &&
        channel.address &&
        Buffer.isBuffer(body)
      ) {
        const incoming = await this.web.receiveEmail(credential, body, headers, channel.address);
        if (incoming) await this.store.accept(channel, incoming);
      } else throw new ChannelError(401, 'Invalid webhook credentials.');
    }
  }

  async apiMessage(id: string, messageId: string, headers: Headers) {
    const channel = await this.apiChannel(headers);
    if (channel.id !== id) throw new ChannelError(404, 'Channel message not found.');
    const inboxId = stableId(channel.id, messageId);
    const [entry] = await this.store.db
      .select({ status: channelInbox.status })
      .from(channelInbox)
      .where(
        and(
          eq(channelInbox.tenantId, channel.tenantId),
          eq(channelInbox.profileId, channel.profileId),
          eq(channelInbox.channelId, channel.id),
          eq(channelInbox.id, inboxId),
        ),
      );
    if (!entry) throw new ChannelError(404, 'Channel message not found.');
    if (entry.status !== 'submitted') return { status: entry.status };
    const [run] = await this.store.db
      .select({ text: runs.output })
      .from(runs)
      .where(
        and(
          eq(runs.tenantId, channel.tenantId),
          eq(runs.profileId, channel.profileId),
          eq(runs.requestKey, communicationKey('channel', inboxId)),
          eq(runs.status, 'completed'),
        ),
      );
    return { status: entry.status, text: run?.text ?? '' };
  }

  async complete(
    channel: ChannelRow,
    input: {
      user: string;
      group?: { id: string; mentioned?: boolean; replyToAgent?: boolean };
      text: string;
      requestId: string;
      signal: AbortSignal;
      onText?: (delta: string) => void | Promise<void>;
    },
  ) {
    const scope = channelScope(channel);
    const initial = await this.store.db.transaction((tx) =>
      this.store.contact(
        channel,
        input.group
          ? {
              address: `group:${input.group.id}`,
              actor: input.user,
              title: input.group.id,
              scope: 'group',
            }
          : {
              address: `direct:${input.user}`,
              actor: input.user,
              title: input.user,
              scope: 'direct',
            },
        tx,
      ),
    );
    if (input.group && !input.group.mentioned && !input.group.replyToAgent)
      throw new ChannelError(409, 'A group request must mention the agent or reply to it.');
    const lease = await claimContact(this.store, scope, initial.id);
    if (!lease) throw new ChannelError(409, 'This contact already has an active turn.');
    try {
      const [contact] = await this.store.db
        .select()
        .from(contacts)
        .where(
          and(
            agentScope(contacts, scope),
            eq(contacts.channelId, channel.id),
            eq(contacts.id, initial.id),
          ),
        );
      const current = await this.store.find(scope);
      if (contact?.status !== 'approved' || !contact.aiEnabled || !current.enabled)
        throw new ChannelError(403, 'This API contact needs owner approval or is paused.');
      const reply = await this.runner({
        ...scope,
        source: 'channel',
        conversationId: contact.sessionId ?? undefined,
        text: input.text,
        requestId: stableId('openai', channel.id, contact.id, input.requestId),
        signal: input.signal,
        onText: input.onText,
      });
      await this.store.db.transaction(async (tx) => {
        await lease.fence(tx);
        await tx
          .update(contacts)
          .set({ sessionId: reply.conversationId, updatedAt: new Date() })
          .where(
            and(
              agentScope(contacts, scope),
              eq(contacts.channelId, channel.id),
              eq(contacts.id, contact.id),
            ),
          );
      });
      return reply;
    } finally {
      await lease.release();
    }
  }

  tools(tenantId: string, agentId: string, signal?: AbortSignal): RuntimeTool[] {
    const listSchema = z.strictObject({});
    return [
      {
        spec: {
          name: 'list_contacts',
          description:
            'List enabled channels and approved contacts. Matching non-null personId values identify the same person across channels.',
          inputSchema: toolInputSchema(listSchema),
        },
        execute: async (input) => {
          if (!listSchema.safeParse(input).success) return { error: 'Provide an empty object.' };
          signal?.throwIfAborted();
          const scope = { tenantId, agentId };
          const [allChannels, allContacts] = await Promise.all([
            this.store.list(scope),
            this.store.listContacts(scope),
          ]);
          const enabled = allChannels.filter(({ enabled }) => enabled);
          const channelIds = new Set(enabled.map(({ id }) => id));
          return {
            channels: enabled.map(({ id, type, address, handle }) => ({
              id,
              type,
              address,
              handle,
            })),
            contacts: allContacts
              .filter(({ status, channelId }) => status === 'approved' && channelIds.has(channelId))
              .slice(0, 100),
          };
        },
      },
      {
        spec: {
          name: 'request_contact',
          description:
            'Add a direct contact for owner approval. This does not send a message or approve the contact. Use a connected channel ID and its email address, Telegram chat ID, or WhatsApp phone number.',
          inputSchema: toolInputSchema(contactRequest),
        },
        execute: async (input) => {
          const value = contactRequest.safeParse(input).data;
          if (!value) return { error: 'Provide a channel ID and address.' };
          signal?.throwIfAborted();
          try {
            const channel = await this.store.find({
              tenantId,
              agentId,
              channelId: value.channelId,
            });
            const address = addressForContact(channel, value.address);
            if (!address) return { error: 'This channel needs a valid direct address.' };
            const row = await this.store.db.transaction((tx) =>
              this.store.contact(
                channel,
                {
                  scope: 'direct',
                  address,
                  actor: address,
                  title: value.name,
                },
                tx,
                false,
              ),
            );
            return { contact: publicContact(row) };
          } catch (error) {
            if (error instanceof ChannelError) return { error: error.message };
            throw error;
          }
        },
      },
      {
        spec: {
          name: 'send_contact_message',
          description:
            'Queue a message to an approved direct contact using its contact ID. Report queued delivery accurately.',
          inputSchema: toolInputSchema(contactMessage),
        },
        execute: async (input) => {
          const value = contactMessage.safeParse(input).data;
          if (!value) return { error: 'Provide the contact ID and message text.' };
          signal?.throwIfAborted();
          try {
            return await this.queue.queueContact(
              { tenantId, agentId },
              value.contactId,
              value.text,
              value.requestId ?? randomUUID(),
            );
          } catch (error) {
            if (error instanceof ChannelError) return { error: error.message };
            throw error;
          }
        },
      },
    ];
  }
}

function addressForContact(channel: ChannelRow, input: string): string | undefined {
  if (!channel.enabled) return undefined;
  if (channel.type === 'email') return z.email().safeParse(input).data?.toLowerCase();
  if (channel.type === 'telegram' && /^\d{1,19}$/.test(input)) return input;
  if (channel.type === 'whatsapp' && /^\+?[1-9]\d{4,14}$/.test(input))
    return `${input.replace(/^\+/, '')}@s.whatsapp.net`;
  return undefined;
}
