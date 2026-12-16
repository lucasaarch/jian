import { createHash } from 'node:crypto';
import type { AnyMessageContent, WAMessageContent } from 'baileys';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Incoming } from '#gateway/core/channels/channel.js';
import type {
  CommunicationAttachment,
  OriginalAudio,
} from '#gateway/core/communications/runner.js';
import {
  AudioNotConfiguredError,
  audioInputTypes,
  type ConversationAudio,
  maxAudioBytes,
} from '#gateway/core/media/audio.js';
import * as log from '#gateway/logger.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { contacts, type deliveries, mediaAssets } from '#gateway/platform/database/schema.js';
import type { MasterKeyring } from '#gateway/platform/security/master-keyring.js';
import type { ChannelRow } from './channel-store.js';
import { voiceNote } from './voice-note.js';

const reference = z.object({
  type: z.enum(['image', 'audio', 'document', 'sticker', 'video']),
  mediaType: z.string(),
  filename: z.string(),
  length: z.number(),
  voice: z.boolean().optional(),
  key: z.string(),
  hash: z.string(),
  directPath: z.string().nullish(),
  url: z.string().nullish(),
});

function mediaScope(channel: ChannelRow, id: string) {
  return `whatsapp:${channel.profileId}:${channel.id}:${id}`;
}

// Queue only the encrypted download reference. Pending contacts cannot trigger downloads or transcription.
export function whatsappMedia(
  content: WAMessageContent,
  channel: ChannelRow,
  id: string,
  keyring: MasterKeyring,
) {
  const item =
    content.imageMessage ??
    content.audioMessage ??
    content.documentMessage ??
    content.videoMessage ??
    content.stickerMessage;
  if (!item) return;
  const type = content.imageMessage
    ? 'image'
    : content.audioMessage
      ? 'audio'
      : content.documentMessage
        ? 'document'
        : content.videoMessage
          ? 'video'
          : 'sticker';
  const mediaType =
    item.mimetype?.split(';')[0]?.trim().toLowerCase() ||
    (type === 'audio'
      ? 'audio/ogg'
      : type === 'sticker'
        ? 'image/webp'
        : type === 'image'
          ? 'image/jpeg'
          : 'application/octet-stream');
  const filename =
    content.documentMessage?.fileName?.slice(0, 255) ||
    `WhatsApp ${type}.${mediaType.split('/')[1] || 'bin'}`;
  const data = {
    type,
    mediaType,
    filename,
    length: Number(item.fileLength ?? 0),
    voice: content.audioMessage?.ptt === true,
    key: Buffer.from(item.mediaKey ?? []).toString('base64'),
    hash: Buffer.from(item.fileSha256 ?? []).toString('base64'),
    directPath: item.directPath,
    url: item.url,
  };
  return keyring.encryptCredential(channel.tenantId, mediaScope(channel, id), JSON.stringify(data));
}

export async function receiveWhatsAppMedia(
  channel: ChannelRow,
  incoming: Incoming,
  keyring: MasterKeyring,
  audio: Pick<ConversationAudio, 'transcribe'>,
  signal: AbortSignal,
): Promise<{ text: string; attachment?: CommunicationAttachment; originalAudio?: OriginalAudio }> {
  if (!incoming.media) return { text: incoming.text };
  const unavailable = (reason: string) => {
    log.warn('WhatsApp attachment unavailable', { channelId: channel.id, reason });
    return {
      text: [incoming.text.slice(0, 15800), `[WhatsApp attachment unavailable. ${reason}]`]
        .filter(Boolean)
        .join('\n'),
    };
  };

  try {
    const data = reference.parse(
      JSON.parse(
        keyring
          .decryptCredential(channel.tenantId, mediaScope(channel, incoming.id), incoming.media)
          .toString('utf8'),
      ),
    );
    const { mediaType, filename } = data;
    const audioType = audioInputTypes.find((mime) => mime === mediaType);
    const image = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mediaType);
    if (
      data.type === 'video' ||
      (!image && !audioType && mediaType !== 'application/pdf' && mediaType !== 'text/plain')
    )
      return unavailable('Unsupported file type.');
    if (data.length > maxAudioBytes) return unavailable('File exceeds 10 MB.');
    const { downloadContentFromMessage } = await import('baileys');
    const download = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    download.throwIfAborted();
    const stream = await downloadContentFromMessage(
      {
        mediaKey: Buffer.from(data.key, 'base64'),
        directPath: data.directPath,
        url: data.url,
      },
      data.type,
      { options: { signal: download, redirect: 'error' } },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      download.throwIfAborted();
      size += chunk.length;
      if (size > maxAudioBytes) return unavailable('File exceeds 10 MB.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (
      !size ||
      (data.length && data.length !== size) ||
      !data.hash ||
      createHash('sha256').update(bytes).digest('base64') !== data.hash
    )
      return unavailable('The file could not be verified.');
    const encoded = bytes.toString('base64');
    if (audioType) {
      const originalAudio = { data: encoded, mediaType, filename, voice: data.voice === true };
      try {
        const transcript = await audio.transcribe(
          channel.tenantId,
          { data: encoded, mediaType: audioType },
          signal,
          channel.profileId,
        );
        if (!transcript.trim()) return { ...unavailable('No speech detected.'), originalAudio };
        return {
          text: incoming.text,
          originalAudio: { ...originalAudio, transcript },
          attachment: {
            type: 'file',
            mediaType: 'text/plain',
            filename,
            data: Buffer.from(`Audio transcript\n\n${transcript}`).toString('base64'),
          },
        };
      } catch (error) {
        signal.throwIfAborted();
        return {
          ...unavailable(
            error instanceof AudioNotConfiguredError
              ? 'Audio transcription is not configured.'
              : 'Audio transcription failed.',
          ),
          originalAudio,
        };
      }
    }
    return {
      text: incoming.text,
      attachment: { type: image ? 'image' : 'file', mediaType, filename, data: encoded },
    };
  } catch {
    signal.throwIfAborted();
    return unavailable('Download failed.');
  }
}

export async function whatsappContent(
  db: LegacyJianDatabase,
  delivery: typeof deliveries.$inferSelect,
  signal?: AbortSignal,
): Promise<AnyMessageContent> {
  if (!delivery.mediaId) {
    if (!delivery.notice) throw new Error('Missing message content.');
    return { text: delivery.notice };
  }
  if (!delivery.sourceRunId) throw new Error('Missing media source.');
  const [asset] = await db
    .select({
      data: mediaAssets.data,
      mime: mediaAssets.mimeType,
      key: mediaAssets.sourceKey,
      name: mediaAssets.name,
      voice: mediaAssets.voice,
    })
    .from(mediaAssets)
    .innerJoin(
      contacts,
      and(
        eq(contacts.tenantId, mediaAssets.tenantId),
        eq(contacts.profileId, mediaAssets.profileId),
        eq(contacts.sessionId, mediaAssets.sessionId),
        eq(contacts.chatId, delivery.chatId),
        eq(contacts.channelId, delivery.channelId),
        eq(contacts.status, 'approved'),
        eq(contacts.aiEnabled, true),
      ),
    )
    .where(
      and(
        eq(mediaAssets.tenantId, delivery.tenantId),
        eq(mediaAssets.profileId, delivery.profileId),
        eq(mediaAssets.runId, delivery.sourceRunId),
        eq(mediaAssets.id, delivery.mediaId),
        eq(mediaAssets.held, false),
      ),
    )
    .limit(1);
  if (asset?.key === `generated-image:${delivery.mediaId}` && asset.mime.startsWith('image/'))
    return { image: Buffer.from(asset.data, 'base64'), mimetype: asset.mime };
  if (asset?.key === `generated-audio:${delivery.mediaId}` && asset.mime.startsWith('audio/'))
    return voiceNote(Buffer.from(asset.data, 'base64'), asset.mime, signal);
  if (asset?.key === `received:${delivery.mediaId}`) {
    const bytes = Buffer.from(asset.data, 'base64');
    if (asset.mime.startsWith('image/')) return { image: bytes, mimetype: asset.mime };
    if (asset.mime.startsWith('audio/'))
      return {
        audio: bytes,
        mimetype: asset.voice && asset.mime === 'audio/ogg' ? 'audio/ogg; codecs=opus' : asset.mime,
        ptt: asset.voice,
      };
    return { document: bytes, mimetype: asset.mime, fileName: asset.name || 'Attachment' };
  }
  throw new Error('WhatsApp media is unavailable.');
}
