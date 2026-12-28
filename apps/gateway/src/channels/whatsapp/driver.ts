import { fileNameOf, type InlineMedia } from '@jian/contracts';
import {
  type AnyMessageContent,
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  type Contact,
  DisconnectReason,
  initAuthCreds,
  jidDecode,
  makeWASocket,
  normalizeMessageContent,
  proto,
  S_WHATSAPP_NET,
  type SignalDataTypeMap,
  type WAMessage,
  type WASocket,
} from 'baileys';
import { readCapped } from '../../core/read-capped.js';
import { asJpeg } from '../../media/picture.js';
import type { OutgoingMessage } from '../channel.js';
import { MAX_DEVICE_SESSION_BYTES } from './connections.js';
import { DeviceIntake } from './intake.js';
import { attachmentOf, describeWhatsApp, readWhatsAppContent } from './media.js';
import { quietLibsignal } from './quiet.js';
import type { DeviceFactory, InboxAddress } from './types.js';
import { DEVICE_SEND_TIMEOUT_MS } from './types.js';

/** Signal rotates keys in bursts; one grouped write per burst instead of one per key. */
const SESSION_WRITE_DELAY_MS = 1000;

/** The longest message the channel takes, in characters; longer ones are not read. */
const MAX_TEXT_CHARS = 8000;

/** A thumbnail is a few kilobytes; anything much larger is not what was asked for. */
const MAX_AVATAR_BYTES = 120_000;

/** Keeps a fresh QR inside the 45 s window the panel publishes; the library defaults to 60 s. */
const QR_REFRESH_MS = 30_000;

const CONTACT_JID = /^\d+@(c\.us|lid)$/;

/** A room is addressed by the group's own JID; its participants keep their personal ones. */
const GROUP_JID = /^[\d-]{1,80}@g\.us$/;

/** Servers the protocol uses for a single person, mapped onto the JIDs the channel contract takes. */
const CONTACT_SERVERS: Record<string, 'c.us' | 'lid' | undefined> = {
  'c.us': 'c.us',
  hosted: 'c.us',
  's.whatsapp.net': 'c.us',
  'hosted.lid': 'lid',
  lid: 'lid',
};

interface SilentLogger {
  level: string;
  child(): SilentLogger;
  trace(): void;
  debug(): void;
  info(): void;
  warn(): void;
  error(): void;
}

/** The socket demands a logger. Session material flows through it, so it stays a sink. */
const silent: SilentLogger = {
  level: 'silent',
  child: () => silent,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** The gateway stores `@c.us`/`@lid` allowlists; the protocol addresses users by `@s.whatsapp.net`. */
const toContactJid = (jid: string | null | undefined) => {
  const decoded = jidDecode(jid ?? undefined);
  const server = decoded && CONTACT_SERVERS[decoded.server];
  const contact = server ? `${decoded?.user}@${server}` : '';

  return CONTACT_JID.test(contact) ? contact : undefined;
};

// Keep the address book private to this socket. Only names matching an actual
// direct conversation leave it. A profile notification must not displace a saved name.
function contactNames() {
  const entries = new Map<string, { name: string; saved: boolean }>();
  const changed = new Map<string, string>();
  const update = (contacts: Partial<Contact>[]) => {
    for (const contact of contacts) {
      const saved = cleanName(contact.name);
      const name = saved ?? cleanName(contact.notify) ?? cleanName(contact.verifiedName);
      if (!name) continue;
      for (const jid of [contact.id, contact.lid, contact.phoneNumber]) {
        const id = toContactJid(jid);
        if (!id) continue;
        const previous = entries.get(id);
        if (previous?.saved && !saved) continue;
        entries.set(id, { name, saved: !!saved });
        if (previous?.name !== name) changed.set(id, name);
      }
    }
  };
  return { update, changed, get: (id: string) => entries.get(id)?.name };
}

function cleanName(value?: string | null) {
  return (
    value
      ?.replaceAll('\0', '')
      .trim()
      .slice(0, 100)
      .replace(/\p{Surrogate}/gu, '') || undefined
  );
}

const toDeviceJid = (chatId: string) => {
  if (GROUP_JID.test(chatId)) {
    return chatId;
  }

  return CONTACT_JID.test(chatId) ? chatId.replace(/@c\.us$/, '@s.whatsapp.net') : undefined;
};

/**
 * Where a message says whom it mentions and which message it answers. Every kind of message
 * carries it — a sticker or a voice note answering someone too — so it is read from whichever
 * kind this one is, not from a list that can miss one.
 */
export const contextOf = (message: WAMessage): proto.IContextInfo | undefined => {
  const content = normalizeMessageContent(message.message);
  const document = content?.documentWithCaptionMessage?.message?.documentMessage;

  for (const part of [...Object.values(content ?? {}), document]) {
    const info = (part as { contextInfo?: proto.IContextInfo } | null | undefined)?.contextInfo;

    if (info) return info;
  }

  return undefined;
};

/** How many recent messages the device remembers, to say what a reaction was to. */
const REMEMBERED_MESSAGES = 500;

/**
 * How a file goes out: a picture or a video as one, an Ogg recording as a voice note, other
 * audio as a track, and anything else as a document under its name. A voice note takes no
 * caption, so its text is lost; the gateway sends generated speech without one.
 */
export function outgoingMedia(media: InlineMedia, text: string): AnyMessageContent {
  const data = Buffer.from(media.data, 'base64');
  const caption = text ? { caption: text } : {};

  if (media.mimeType.startsWith('image/'))
    return { image: data, mimetype: media.mimeType, ...caption };
  if (media.mimeType.startsWith('video/'))
    return { video: data, mimetype: media.mimeType, ...caption };
  if (media.mimeType === 'audio/ogg')
    return { audio: data, mimetype: 'audio/ogg; codecs=opus', ptt: true };
  if (media.mimeType.startsWith('audio/') && !media.name)
    return { audio: data, mimetype: media.mimeType };

  return {
    document: data,
    mimetype: media.mimeType,
    fileName: fileNameOf(media.mimeType, media.name),
    ...caption,
  };
}

/** Someone the agent may name in a group; `alias` is another address of theirs, such as the phone. */
export interface Mentionable {
  id: string;
  name: string;
  alias?: string;
}

/**
 * WhatsApp marks someone only when the text carries `@<number>` and the message lists their
 * address. The agent writes names, so each `@Name` of someone in the group becomes their number;
 * longer names go first, so "@Ana Paula" is never read as "@Ana". A number already written
 * stays, and marks that person too; their alias written by hand becomes their address.
 */
export function withMentions(
  text: string,
  people: Mentionable[] = [],
): { text: string; mentions: string[] } {
  const known = people
    .map((person) => ({ ...person, name: person.name.trim(), user: person.id.split('@')[0] }))
    .filter((person) => person.name && CONTACT_JID.test(person.id))
    .sort((left, right) => right.name.length - left.name.length);
  const mentioned = new Map<string, string>();
  const address = (id: string) => id.replace(/@c\.us$/, '@s.whatsapp.net');
  let written = text;

  for (const person of known) {
    const escaped = person.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A name ends where a word does, so "@Ana" leaves "@Anabela" alone.
    const pattern = new RegExp(`@${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
    const alias = person.alias?.split('@')[0];

    written = written.replace(pattern, `@${person.user}`);
    if (alias && alias !== person.user) {
      written = written.replace(new RegExp(`@${alias}(?!\\d)`, 'g'), `@${person.user}`);
    }
  }

  // Read after the names are replaced, so a name and a number written by hand count alike.
  for (const person of known) {
    if (new RegExp(`@${person.user}(?!\\d)`).test(written)) {
      mentioned.set(person.user ?? '', address(person.id));
    }
  }

  return { text: written, mentions: [...mentioned.values()] };
}

/** A mention needs the rewritten text and the list together; a sticker or voice note has no text. */
const outgoing = (
  text: string,
  media: InlineMedia | undefined,
  people: Mentionable[] = [],
): AnyMessageContent => {
  const marked = withMentions(text, people);
  const mentions = marked.mentions.length ? { mentions: marked.mentions } : {};

  if (!media) return { text: marked.text, ...mentions };

  const content = outgoingMedia(media, marked.text);

  return 'caption' in content ? ({ ...content, ...mentions } as AnyMessageContent) : content;
};

/** The close reason travels as a Boom payload; read it structurally rather than depend on Boom. */
const statusCodeOf = (error: unknown) =>
  (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;

/** The persisted shape: credentials plus the Signal key buckets, both JSON with encoded binaries. */
type StoredSession = { creds: AuthenticationCreds; keys: Record<string, Record<string, unknown>> };

export function createWhatsAppDeviceFactory(): DeviceFactory {
  return async (_id, store, callbacks) => {
    const saved = await store.load();
    const session: StoredSession = saved
      ? (JSON.parse(saved.toString('utf8'), BufferJSON.reviver) as StoredSession)
      : { creds: initAuthCreds(), keys: {} };

    if (!session?.creds?.noiseKey) {
      throw new Error('Stored WhatsApp session is unusable');
    }

    let socket: WASocket | undefined;
    const names = contactNames();
    const rooms = new Map<string, { subject?: string; byLid: boolean } | undefined>();
    let closed = false;
    let dirty = false;
    let writing: Promise<void> = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopping: Promise<void> | undefined;

    const persist = async () => {
      dirty = false;
      const data = Buffer.from(JSON.stringify(session, BufferJSON.replacer), 'utf8');

      if (data.length > MAX_DEVICE_SESSION_BYTES) {
        throw new Error('Device session size limit exceeded');
      }

      // Serialize the writes: the store rewrites the whole session, so order decides the survivor.
      writing = writing.catch(() => {}).then(() => store.save(data));
      await writing;
    };

    const flush = async () => {
      clearTimeout(timer);
      timer = undefined;

      if (dirty) {
        await persist();
      }

      await writing;
    };

    const scheduleWrite = () => {
      dirty = true;

      if (timer || closed) return;

      timer = setTimeout(() => {
        timer = undefined;
        void persist().catch(failed);
      }, SESSION_WRITE_DELAY_MS);
      timer.unref();
    };

    const stop = (logout: boolean): Promise<void> => {
      if (stopping) return stopping;

      stopping = (async () => {
        const current = socket;
        closed = true;
        current?.ev.removeAllListeners('connection.update');
        current?.ev.removeAllListeners('creds.update');
        current?.ev.removeAllListeners('messages.upsert');
        current?.ev.removeAllListeners('contacts.upsert');
        current?.ev.removeAllListeners('contacts.update');

        if (logout) {
          clearTimeout(timer);
          timer = undefined;
          dirty = false;
          await current?.logout().catch(() => {});
          await store.clear().catch(() => {});
        } else {
          // A dropped last write unpairs the device on the next start; never leave one pending.
          await flush().catch(() => {});
        }

        await current?.end(undefined).catch(() => {});
      })();

      return stopping;
    };

    const failed = async () => {
      if (closed) return;
      await callbacks.failed().catch(() => {});
      await stop(false).catch(() => {});
    };

    const handle = (action: () => Promise<void>) => {
      if (!closed) void action().catch(failed);
    };

    const auth: AuthenticationState = {
      creds: session.creds,
      keys: {
        async *listIds(type) {
          yield* Object.keys(session.keys[type] ?? {});
        },
        get: <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const bucket = session.keys[type];
          const found: { [id: string]: SignalDataTypeMap[T] } = {};

          for (const id of ids) {
            const value = bucket?.[id];

            if (value === undefined || value === null) continue;

            // JSON keeps this one as a plain object; the socket expects the decoded protobuf.
            found[id] = (
              type === 'app-state-sync-key'
                ? proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>)
                : value
            ) as SignalDataTypeMap[T];
          }

          return found;
        },
        set: (data) => {
          for (const [type, entries] of Object.entries(data)) {
            session.keys[type] ??= {};
            const bucket = session.keys[type];

            for (const [id, value] of Object.entries(entries ?? {})) {
              if (value === null || value === undefined) {
                delete bucket[id];
              } else {
                bucket[id] = value;
              }
            }
          }

          scheduleWrite();
        },
      },
    };

    const opened = async () => {
      const accountId = toContactJid(socket?.user?.id);

      if (!accountId) {
        throw new Error('WhatsApp did not report a linked account');
      }

      // Pairing credentials are only durable once written; report connected after they land.
      await flush();
      await callbacks.ready(accountId);
    };

    const dropped = async (loggedOut: boolean) => {
      if (!loggedOut) {
        await flush().catch(() => {});
      }

      closed = true;
      clearTimeout(timer);
      timer = undefined;
      await callbacks.disconnected(loggedOut);
    };

    /** Asked once per room and kept in memory: a subject is a label, never an authorization. */
    const roomOf = async (jid: string) => {
      if (rooms.has(jid)) {
        return rooms.get(jid);
      }

      const room = await socket
        ?.groupMetadata(jid)
        .then((data) => ({
          ...(data.subject ? { subject: data.subject.slice(0, 100) } : {}),
          byLid: data.addressingMode === 'lid',
        }))
        .catch(() => undefined);

      rooms.set(jid, room);

      return room;
    };
    const subjectOf = async (jid: string) => (await roomOf(jid))?.subject;

    /**
     * The gateway stores people by phone, but a room that addresses people by LID links a
     * mention only to the LID: a phone there shows as a bare number and notifies nobody. The
     * phone stays as an alias, so a number the agent writes by hand still marks the person.
     */
    const mentionable = async (jid: string, people: OutgoingMessage['people'] = []) => {
      if (!GROUP_JID.test(jid) || !people.length) return [];
      if (!(await roomOf(jid))?.byLid) return people;

      return Promise.all(
        people.map(async (person): Promise<Mentionable> => {
          if (!person.id.endsWith('@c.us')) return person;

          const lid = toContactJid(
            await socket?.signalRepository.lidMapping
              .getLIDForPN(person.id.replace(/@c\.us$/, '@s.whatsapp.net'))
              .catch(() => null),
          );

          return lid?.endsWith('@lid') ? { ...person, id: lid, alias: person.id } : person;
        }),
      );
    };

    /**
     * A participant as the gateway addresses them: the phone JID. Rooms increasingly name people
     * by LID, in mentions and quotes too, and a LID is compared with nothing the gateway stores,
     * so it is resolved through the account's mapping — this account's own LID included.
     */
    const personOf = async (jid: string | null | undefined) => {
      const contact = toContactJid(jid);

      if (!contact?.endsWith('@lid')) {
        return contact;
      }

      if (jidDecode(socket?.user?.lid)?.user === contact.split('@')[0]) {
        return toContactJid(socket?.user?.id);
      }

      return (
        toContactJid(await socket?.signalRepository.lidMapping.getPNForLID(jid ?? '')) ?? contact
      );
    };

    /**
     * What recent messages said and whether this account wrote them. A reaction names only the
     * id of the message it is on; this is how the agent learns which one, and whether it was
     * its own. Kept in memory: after a restart a reaction says only that it was a reaction.
     */
    const said = new Map<string, { text: string; mine: boolean }>();
    const remember = (id: string | null | undefined, text: string | undefined, mine: boolean) => {
      if (!id || !text) return;
      said.delete(id);
      said.set(id, { text: text.slice(0, 1000), mine });
      if (said.size > REMEMBERED_MESSAGES) said.delete(said.keys().next().value as string);
    };

    /**
     * Who a message is from and where it belongs. In a room the conversation is the group and the
     * sender is the participant, so the two identifiers part ways: approval is decided about the
     * room, delivery goes back to it. A person may be addressed by LID; the authenticated phone
     * mapping keeps an existing allowlist working after WhatsApp switches identifier formats.
     * Never read from the message's text, which the sender writes.
     */
    const whoSent = async (message: WAMessage): Promise<InboxAddress | undefined> => {
      const remote = message.key.remoteJid ?? '';
      const requestKey = message.key.id ?? '';

      if (GROUP_JID.test(remote)) {
        const from = await personOf(message.key.participantAlt ?? message.key.participant);

        return from ? { actorId: from, chatId: remote, requestKey, scope: 'group' } : undefined;
      }

      const phone = remote.endsWith('@lid')
        ? (message.key.remoteJidAlt ??
          (await socket?.signalRepository.lidMapping.getPNForLID(remote)))
        : undefined;
      const sender = toContactJid(phone) ?? toContactJid(remote);

      return sender ? { actorId: sender, chatId: sender, requestKey, scope: 'direct' } : undefined;
    };

    const intake = new DeviceIntake();

    const deliver = async (message: WAMessage) => {
      if (message.key.fromMe || !message.key.id) return;
      const address = message.key.remoteJid ?? '';
      if (!GROUP_JID.test(address) && !toContactJid(address)) return;
      const requestKey = message.key.id;
      let who: InboxAddress | undefined;
      const reaction = normalizeMessageContent(message.message)?.reactionMessage;
      const context = contextOf(message);
      let text: string;
      let media: InlineMedia[] | undefined;
      let answered: { text?: string; mine: boolean; target?: string } | undefined;

      if (reaction) {
        // An emptied reaction takes one back; there is nothing new to read.
        if (!reaction.text || !reaction.key?.id) return;
        text = reaction.text;
        const target = said.get(reaction.key.id);
        // The key is written from the reactor's side: in a chat, a message that is not theirs is
        // this account's; in a room, its participant says whose it is.
        const ours = GROUP_JID.test(address)
          ? (await personOf(reaction.key.participant)) === toContactJid(socket?.user?.id)
          : !reaction.key.fromMe;
        answered = {
          mine: target?.mine ?? ours,
          target: reaction.key.id,
          ...(target ? { text: target.text } : {}),
        };
      } else {
        remember(requestKey, describeWhatsApp(message.message), false);
        const { attachment, caption } = attachmentOf(message.message);

        // Everything that would refuse this message is asked first: a repeat, a paused chat, a
        // full inbox or a caption too long to take must not cost a download of up to 16 MB.
        if (attachment) {
          if ((caption?.length ?? 0) > MAX_TEXT_CHARS) return;
          who = await whoSent(message);
          if (!who || !(await callbacks.admit(who))) return;
        }

        ({ text, media } = await readWhatsAppContent(message));

        if (context?.stanzaId) {
          const quoted =
            describeWhatsApp(context.quotedMessage) ?? said.get(context.stanzaId)?.text;
          answered = {
            mine: said.get(context.stanzaId)?.mine ?? false,
            target: context.stanzaId,
            ...(quoted ? { text: quoted } : {}),
          };
        }
      }

      if (!text?.trim() || text.length > MAX_TEXT_CHARS) {
        return;
      }

      who ??= await whoSent(message);
      if (!who) return;

      const own = toContactJid(socket?.user?.id);
      const about = answered
        ? {
            ...(answered.target ? { target: answered.target } : {}),
            ...(answered.text !== undefined ? { quoted: { text: answered.text } } : {}),
            ...(reaction ? { reaction: true } : {}),
          }
        : {};

      const profileName = cleanName(message.pushName);
      if (who.scope === 'group') {
        const { actorId: from, chatId: remote } = who;
        const subject = await subjectOf(remote);
        const mentions = (
          await Promise.all((context?.mentionedJid ?? []).map((jid) => personOf(jid)))
        ).filter((jid): jid is string => Boolean(jid));
        // Whose message a reply answers or a reaction is on: the agent's own speaks to it, and
        // anyone else's is how the gateway names them above the quote.
        const replyTo = reaction
          ? answered?.mine
            ? own
            : await personOf(reaction.key?.participant)
          : context?.stanzaId
            ? await personOf(context.participant)
            : undefined;

        await callbacks.message({
          actorId: from,
          chatId: remote,
          text,
          ...(media ? { media } : {}),
          requestKey,
          scope: 'group',
          ...(subject ? { groupName: subject } : {}),
          ...(profileName ? { displayName: profileName } : {}),
          mentions,
          channelMessage: {
            id: requestKey,
            ...(message.key.participant ? { participant: message.key.participant } : {}),
          },
          ...(replyTo ? { replyTo } : {}),
          ...about,
        });

        return;
      }

      const sender = who.actorId;
      const alternate = toContactJid(message.key.remoteJidAlt);
      const displayName =
        names.get(sender) ??
        names.get(toContactJid(address) ?? '') ??
        (alternate && names.get(alternate)) ??
        profileName;

      // Use the authenticated message's sender, never an actor ID supplied inside its text.
      await callbacks.message({
        channelMessage: { id: requestKey },
        actorId: sender,
        chatId: sender,
        ...(displayName ? { displayName } : {}),
        text,
        ...(media ? { media } : {}),
        requestKey,
        scope: 'direct',
        mentions: [],
        ...(answered?.mine && own ? { replyTo: own } : {}),
        ...about,
      });
    };

    return {
      names,
      start: async () => {
        if (socket || closed) return;

        quietLibsignal();

        socket = makeWASocket({
          auth,
          logger: silent,
          browser: ['Jian Gateway', 'Chrome', '1.0.0'],
          qrTimeout: QR_REFRESH_MS,
          markOnlineOnConnect: false,
          syncFullHistory: false,
          shouldSyncHistoryMessage: () => false,
        });

        socket.ev.on('creds.update', scheduleWrite);
        socket.ev.on('connection.update', (update) => {
          const qr = update.qr;

          if (qr) {
            handle(() => callbacks.qr(qr));
          }

          if (update.connection === 'open') {
            handle(opened);
          }

          if (update.connection === 'close') {
            const reason = statusCodeOf(update.lastDisconnect?.error);
            handle(() => dropped(reason === DisconnectReason.loggedOut));
          }
        });
        socket.ev.on('contacts.upsert', names.update);
        socket.ev.on('contacts.update', names.update);
        socket.ev.on('messages.upsert', ({ messages }) => {
          // Messages queued while the worker was down arrive as 'append'; the inbox dedupes them.
          for (const message of messages) {
            // Taken in arrival order per chat, with only a few attachments in memory at once.
            const heavy = Boolean(attachmentOf(message.message).attachment);
            handle(() => intake.take(message.key.remoteJid ?? '', heavy, () => deliver(message)));
          }
        });
      },
      setPicture: async (picture) => {
        const own = socket?.user?.id;

        if (closed || !socket || !own) {
          throw new Error('Device unavailable');
        }

        if (picture) {
          // Baileys' updateProfilePicture recompresses even a prepared JPEG at quality 50.
          // An own-account picture uses the same upload stanza without a group target.
          await socket.query({
            tag: 'iq',
            attrs: { to: S_WHATSAPP_NET, type: 'set', xmlns: 'w:profile:picture' },
            content: [{ tag: 'picture', attrs: { type: 'image' }, content: await asJpeg(picture) }],
          });
        } else {
          await socket.removeProfilePicture(own);
        }
      },
      avatar: async (chatId) => {
        const jid = toDeviceJid(chatId);

        if (closed || !socket || !jid) {
          return undefined;
        }

        // `preview` is the thumbnail: a few kilobytes, which is all a list of contacts needs.
        const url = await socket.profilePictureUrl(jid, 'preview').catch(() => undefined);

        if (!url) {
          return undefined;
        }

        const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return undefined;
        }

        // A picture past the limit is no picture, and is not read to find that out.
        const bytes = await readCapped(response, MAX_AVATAR_BYTES).catch(() => undefined);

        return bytes ? { mimeType: 'image/jpeg', data: bytes.toString('base64') } : undefined;
      },
      typing: async (chatId) => {
        const jid = toDeviceJid(chatId);

        if (closed || !socket || !jid) {
          return;
        }

        try {
          await socket.sendPresenceUpdate('composing', jid);
        } catch {
          // A bubble nobody saw is not worth failing anything over.
        }
      },
      send: async (chatId, text, signal, media, people) => {
        const jid = toDeviceJid(chatId);

        if (closed || !socket || !jid) {
          throw new Error('Device unavailable');
        }

        const live = socket;

        const deadline = AbortSignal.any([signal, AbortSignal.timeout(DEVICE_SEND_TIMEOUT_MS)]);
        deadline.throwIfAborted();
        let abort: () => void = () => {};
        const interrupted = new Promise<never>((_resolve, reject) => {
          abort = () => reject(new Error('WhatsApp send interrupted'));
          deadline.addEventListener('abort', abort, { once: true });
        });

        try {
          // The deadline only rejects this wait. Baileys cannot cancel an in-flight send, so a
          // timeout is recorded as uncertain upstream and must not tear the linked device down —
          // that used to mark the connection broken and invite a later reconnect path to look
          // like a second delivery of the same words.
          const result = await Promise.race([
            mentionable(jid, people).then((known) =>
              live.sendMessage(jid, outgoing(text, media, known)),
            ),
            interrupted,
          ]);

          if (!result?.key.id) {
            throw new Error('WhatsApp send was not confirmed');
          }

          remember(
            result.key.id,
            text || (media?.name ? `[File: ${media.name}]` : '[Media]'),
            true,
          );

          return result.key.id;
        } catch (error) {
          if (closed || !socket) {
            throw new Error('WhatsApp send was not confirmed');
          }

          // A hard socket failure still ends the device; a missed ack alone does not.
          if (!deadline.aborted) {
            void failed();
          }

          throw error instanceof Error ? error : new Error('WhatsApp send was not confirmed');
        } finally {
          deadline.removeEventListener('abort', abort);
        }
      },
      react: async (chatId, reaction, signal) => {
        const jid = toDeviceJid(chatId);
        if (closed || !socket || !jid) throw new Error('Device unavailable');
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(DEVICE_SEND_TIMEOUT_MS)]);
        deadline.throwIfAborted();
        let abort: () => void = () => {};
        const interrupted = new Promise<never>((_resolve, reject) => {
          abort = () => reject(new Error('WhatsApp reaction interrupted'));
          deadline.addEventListener('abort', abort, { once: true });
        });
        try {
          const sent = await Promise.race([
            socket.sendMessage(jid, {
              react: {
                text: reaction.emoji ?? '',
                key: {
                  remoteJid: jid,
                  id: reaction.messageId,
                  fromMe: reaction.fromMe,
                  ...(reaction.participant ? { participant: reaction.participant } : {}),
                },
              },
            }),
            interrupted,
          ]);
          if (!sent?.key.id) throw new Error('WhatsApp reaction was not confirmed');
        } finally {
          deadline.removeEventListener('abort', abort);
        }
      },
      stop,
    };
  };
}
