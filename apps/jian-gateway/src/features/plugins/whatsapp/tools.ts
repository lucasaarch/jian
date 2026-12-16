/** Model-facing operations on the owner's personal WhatsApp account. */
import type { ChatModification } from 'baileys';
import { z } from 'zod';
import { db } from '#gateway/database/default.js';
import { ChannelError } from '#gateway/features/channels/protocol.js';
import { lockWritableTurn } from '#gateway/features/conversations/turn-state.js';
import { previewByteLimit, previewFormats } from '#gateway/features/media/inspection.js';
import { readFile, saveGeneratedFile } from '#gateway/features/media/storage.js';
import { defineTool, type ToolContext } from '#gateway/features/runtime/tools.js';
import { attachmentPart } from '#gateway/features/transports/media.js';
import { voiceNote } from '#gateway/features/transports/voice-note.js';
import { requireWhatsApp, sendWhatsApp } from '#gateway/features/transports/whatsapp.js';
import {
  findPersonalMessage,
  knownPersonalChat,
  linkedPersonalAccount,
  personalChatId,
  personalRead,
  personalSearch,
  readPersonal,
  searchPersonal,
} from './conversations.js';
import { openPersonalMessage, savePersonalChats } from './history.js';

async function connection(context: ToolContext) {
  const account = await linkedPersonalAccount(context);
  if (!account) throw new ChannelError(409, 'Connect your personal WhatsApp in Plugins.');
  return account;
}

export const personalWhatsAppTools = [
  defineTool(
    'list_personal_whatsapp',
    'List recently synchronized conversations in the owner’s WhatsApp.',
    z.strictObject({}),
    false,
    async (context) => searchPersonal(await connection(context), {}),
  ),
  defineTool(
    'list_unread_personal_whatsapp',
    'List conversations known to be unread in the owner’s WhatsApp.',
    z.strictObject({}),
    false,
    async (context) => searchPersonal(await connection(context), { unreadOnly: true }),
  ),
  defineTool(
    'search_personal_whatsapp',
    'Search the owner’s synchronized WhatsApp history. Omit unused filters.',
    personalSearch,
    false,
    async (context, filter) => searchPersonal(await connection(context), filter),
  ),
  defineTool(
    'read_personal_whatsapp',
    'Read a page of synced WhatsApp messages without marking the chat as read.',
    personalRead,
    false,
    async (context, input) => readPersonal(await connection(context), input),
  ),
  defineTool(
    'manage_personal_whatsapp_chat',
    'Apply an explicitly requested read, unread, archive or unarchive change to the selected personal chat.',
    z.strictObject({
      chatId: personalChatId,
      action: z.enum(['mark_read', 'mark_unread', 'archive', 'unarchive']),
    }),
    true,
    async (context, { chatId, action }) => {
      const account = await connection(context);
      const last = await findPersonalMessage(account, chatId);
      if (!last) return { error: 'A synced message is needed to change this chat.' };
      const { participant } = await openPersonalMessage(account, last);
      if (chatId.endsWith('@g.us') && !last.fromMe && !participant)
        return { error: 'Wait for a synced group message with a known sender.' };

      const lastMessages = [
        {
          key: { remoteJid: chatId, id: last.providerId, fromMe: last.fromMe, participant },
          messageTimestamp: Math.floor(last.occurredAt.getTime() / 1000),
        },
      ];
      const archive = action === 'archive' || action === 'unarchive';
      const modification: ChatModification = archive
        ? { archive: action === 'archive', lastMessages }
        : { markRead: action === 'mark_read', lastMessages };
      const device = await requireWhatsApp(account, context.signal);
      await device.socket.chatModify(modification, chatId);
      await savePersonalChats(device.channel, [
        archive
          ? { chatId, archived: action === 'archive' }
          : { chatId, unread: action === 'mark_read' ? 0 : -1 },
      ]);
      return { submitted: true, chatId, action };
    },
  ),
  defineTool(
    'read_personal_whatsapp_media',
    'Inspect a scoped WhatsApp attachment using the exact chat and message IDs from a history result.',
    z.strictObject({ chatId: personalChatId, messageId: z.string().min(1).max(200) }),
    false,
    async (context, { chatId, messageId }) => {
      const account = await connection(context);
      const row = await findPersonalMessage(account, chatId, messageId);
      if (!row) return { error: 'That message is unavailable.' };
      const { attachment } = await openPersonalMessage(account, row);
      if (!attachment) return { error: 'That message has no synced attachment.' };

      const part = await attachmentPart(
        account,
        `${chatId}:${messageId}`,
        Buffer.from(attachment, 'base64'),
        context.signal,
      );
      if (part.type === 'text') return { text: part.text };
      const filename = part.filename ?? 'WhatsApp attachment';
      const bytes = Buffer.from(part.data, 'base64');
      if (part.type === 'file' && part.transcript) return { filename, text: part.transcript };
      if (part.mediaType === 'text/plain')
        return { filename, text: bytes.toString('utf8').slice(0, 8000) };
      if (!previewFormats.has(part.mediaType))
        return { error: 'This attachment cannot be inspected.' };
      if (bytes.length > (context.remainingPreviewBytes ?? previewByteLimit))
        return { error: 'Inspect fewer attachments at once.' };
      const saved = await db.transaction(async (tx) =>
        (await lockWritableTurn(tx, context))
          ? saveGeneratedFile(tx, context, context.toolId, filename, {
              bytes,
              mimeType: part.mediaType,
            })
          : undefined,
      );
      return saved
        ? {
            inspectionFileId: saved,
            previewBytes: bytes.length,
            filename,
            mediaType: part.mediaType,
          }
        : { error: 'The current turn stopped before the attachment could be saved.' };
    },
  ),
  defineTool(
    'send_personal_whatsapp',
    'Send explicitly requested text on the owner’s number to an exact personal chat ID.',
    z.strictObject({ chatId: personalChatId, text: z.string().trim().min(1).max(4000) }),
    true,
    async (context, { chatId, text }) => {
      const account = await connection(context);
      if (!(await knownPersonalChat(account, chatId)))
        return { error: 'Select a synced personal chat first.' };
      const sent = await sendWhatsApp(account, chatId, { text }, context.signal);
      return { submitted: true, chatId, messageId: sent?.key.id ?? null };
    },
  ),
  defineTool(
    'send_personal_whatsapp_file',
    'Send a saved Jian conversation file to an explicitly selected personal WhatsApp chat.',
    z.strictObject({
      chatId: personalChatId,
      fileId: z.uuid(),
      caption: z.string().max(1000).optional(),
    }),
    true,
    async (context, { chatId, fileId, caption }) => {
      const account = await connection(context);
      if (!(await knownPersonalChat(account, chatId)))
        return { error: 'Select a synced personal chat first.' };
      const file = await readFile(context, fileId);
      if (!file || file.bytes > 10 * 1024 * 1024)
        return { error: 'Choose a saved file of up to 10 MB.' };

      const media = file.mimeType.startsWith('image/')
        ? { image: file.content, mimetype: file.mimeType, caption }
        : file.mimeType.startsWith('audio/') && !caption
          ? await voiceNote(file.content, file.mimeType, context.signal)
          : { document: file.content, mimetype: file.mimeType, fileName: file.name, caption };
      const sent = await sendWhatsApp(account, chatId, media, context.signal);
      return { submitted: true, chatId, messageId: sent?.key.id ?? null };
    },
  ),
];
