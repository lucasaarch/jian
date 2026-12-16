/**
 * Keep external download references sealed until a message is approved.
 * Read bounded media through the channel provider and send supported parts to
 * the existing conversation attachment index and transcription pipeline.
 */
import { createHash } from 'node:crypto';
import type { WAMessageContent } from 'baileys';
import { z } from 'zod';
import { credentials } from '#gateway/credentials.js';
import type { conversationContentPart } from '#gateway/features/conversations/turn-protocol.js';
import { transcribeAudio } from '#gateway/features/media/generation.js';
import { audioInputTypes, maxAudioBytes } from '#gateway/features/media/types.js';
import { type ChannelRow, secretScope } from './connections.js';
import { fetchTelegramFile } from './telegram.js';

const base = {
  mediaType: z.string().max(150),
  filename: z.string().max(255),
  length: z.number().finite().nonnegative(),
};
const reference = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('telegram'), fileId: z.string().max(300) }),
  z.object({
    ...base,
    kind: z.literal('whatsapp'),
    category: z.enum(['image', 'audio', 'document', 'sticker', 'video']),
    key: z.string(),
    hash: z.string(),
    directPath: z.string().nullable(),
  }),
]);

export async function sealWhatsAppAttachment(
  content: WAMessageContent,
  channel: ChannelRow,
  id: string,
) {
  const item =
    content.imageMessage ??
    content.audioMessage ??
    content.documentMessage ??
    content.stickerMessage ??
    content.videoMessage;
  if (!item?.mediaKey?.length || !item.directPath?.startsWith('/')) return;

  const category = content.imageMessage
    ? 'image'
    : content.audioMessage
      ? 'audio'
      : content.documentMessage
        ? 'document'
        : content.stickerMessage
          ? 'sticker'
          : 'video';
  const mediaType =
    item.mimetype?.split(';')[0]?.trim().toLowerCase() ||
    (category === 'audio'
      ? 'audio/ogg'
      : category === 'sticker'
        ? 'image/webp'
        : category === 'image'
          ? 'image/jpeg'
          : 'application/octet-stream');
  return credentials.seal(
    secretScope(channel, `inbox:${id}`),
    JSON.stringify({
      kind: 'whatsapp',
      category,
      mediaType,
      filename:
        content.documentMessage?.fileName?.slice(0, 255) ??
        `WhatsApp ${category}.${mediaType.split('/')[1]}`,
      length: Number(item.fileLength ?? 0),
      key: Buffer.from(item.mediaKey).toString('base64'),
      hash: Buffer.from(item.fileSha256 ?? []).toString('base64'),
      directPath: item.directPath,
    }),
  );
}

async function download(channel: ChannelRow, item: z.infer<typeof reference>, signal: AbortSignal) {
  if (item.length > maxAudioBytes) throw new Error('Attachment exceeds the download limit.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  let stream: AsyncIterable<Uint8Array>;
  if (item.kind === 'telegram') {
    stream = await fetchTelegramFile(channel, item.fileId, signal);
  } else {
    const { downloadContentFromMessage } = await import('baileys');
    stream = await downloadContentFromMessage(
      {
        mediaKey: Buffer.from(item.key, 'base64'),
        directPath: item.directPath,
      },
      item.category,
      { options: { signal } },
    );
  }

  for await (const chunk of stream) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > maxAudioBytes) throw new Error('Attachment exceeds the download limit.');
    chunks.push(Buffer.from(chunk));
  }
  const result = Buffer.concat(chunks);
  if (
    item.kind === 'whatsapp' &&
    item.hash &&
    createHash('sha256').update(result).digest('base64') !== item.hash
  )
    throw new Error('Attachment integrity check failed.');
  return result;
}

export async function attachmentPart(
  channel: ChannelRow,
  id: string,
  envelope: Buffer,
  stop: AbortSignal,
): Promise<z.infer<typeof conversationContentPart>> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(35_000)]);
  const item = reference.parse(
    JSON.parse(await credentials.open(secretScope(channel, `inbox:${id}`), envelope)),
  );
  const audio = audioInputTypes.find((mime) => mime === item.mediaType);
  const image = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(item.mediaType);
  const data = (await download(channel, item, signal)).toString('base64');
  const filename = item.filename.replaceAll('\0', ' ');
  if (image) return { type: 'image', data, mediaType: item.mediaType, filename };
  if (audio) {
    const transcript = await transcribeAudio(
      channel.tenantId,
      channel.agentId,
      { data, mediaType: audio },
      signal,
    ).catch(() => undefined);
    signal.throwIfAborted();
    return { type: 'file', data, mediaType: item.mediaType, filename, transcript };
  }
  if (item.mediaType === 'application/pdf' || item.mediaType === 'text/plain')
    return { type: 'file', data, mediaType: item.mediaType, filename };
  return { type: 'text', text: `Attachment: ${filename} (${item.mediaType}).` };
}
