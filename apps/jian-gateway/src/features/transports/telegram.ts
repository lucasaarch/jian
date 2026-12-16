/**
 * Telegram Bot API transport. The webhook token is independent of the bot token
 * and the authenticated route selects the tenant from the stored channel.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { credentials } from '#gateway/credentials.js';
import { ChannelError, type Incoming } from '#gateway/features/channels/protocol.js';
import { type ChannelRow, secretScope } from './connections.js';

const origin = 'https://api.telegram.org';
const botConfig = z.object({ token: z.string(), origin: z.string(), hookToken: z.string() });
const user = z.object({
  id: z.number().int(),
  username: z.string().max(80).optional(),
  first_name: z.string().max(160).optional(),
});
const file = z.object({
  file_id: z.string().min(1).max(300),
  file_size: z.number().int().optional(),
  file_name: z.string().max(255).optional(),
  mime_type: z.string().max(150).optional(),
});
const update = z.object({
  update_id: z.number().int(),
  message: z
    .object({
      message_id: z.number().int(),
      chat: z.object({
        id: z.number().int(),
        type: z.enum(['private', 'group', 'supergroup']),
        title: z.string().max(200).optional(),
      }),
      from: user.optional(),
      text: z.string().max(16_000).optional(),
      caption: z.string().max(16_000).optional(),
      reply_to_message: z.object({ from: user.optional() }).optional(),
      voice: file.optional(),
      audio: file.optional(),
      photo: z.array(file).max(20).optional(),
      document: file.optional(),
      sticker: file.optional(),
    })
    .optional(),
});
type File = z.infer<typeof file>;

async function bot<T>(
  token: string,
  method: string,
  data: object | FormData,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
) {
  const form = data instanceof FormData;
  try {
    const response = await fetch(`${origin}/bot${token}/${method}`, {
      method: 'POST',
      redirect: 'error',
      ...(form ? {} : { headers: { 'content-type': 'application/json' } }),
      body: form ? data : JSON.stringify(data),
      signal: AbortSignal.any([AbortSignal.timeout(12_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw new Error('Telegram request failed.');
    return z.object({ ok: z.literal(true), result: schema }).parse(await response.json()).result;
  } catch {
    signal?.throwIfAborted();
    throw new ChannelError(
      502,
      'Telegram rejected the request. Verify the connection in Channels.',
    );
  }
}

async function config(channel: ChannelRow) {
  if (!channel.secret) throw new ChannelError(409, 'Connect the Telegram account first.');
  return botConfig.parse(
    JSON.parse(await credentials.open(secretScope(channel, 'telegram'), channel.secret)),
  );
}

export async function telegramIdentity(token: string) {
  const { id, username } = await bot(token, 'getMe', {}, user);
  return { id: String(id), username };
}

export async function configureTelegram(
  token: string,
  target: string,
  channelId: string,
  hookToken: string,
) {
  await bot(
    token,
    'setWebhook',
    {
      url: new URL(`/hooks/telegram/${channelId}`, target).toString(),
      secret_token: hookToken,
      allowed_updates: ['message'],
    },
    z.literal(true),
  );
}

export async function deleteTelegramWebhook(channel: ChannelRow) {
  const { token } = await config(channel);
  await bot(token, 'deleteWebhook', { drop_pending_updates: false }, z.literal(true));
}

export async function decodeTelegramMessage(
  channel: ChannelRow,
  header: string | undefined,
  body: unknown,
): Promise<Incoming | undefined> {
  const { hookToken } = await config(channel);
  const expected = Buffer.from(hookToken);
  const supplied = Buffer.from(header ?? '');
  if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied))
    throw new ChannelError(401, 'Invalid Telegram webhook credential.');

  const parsed = update.safeParse(body);
  if (!parsed.success || !parsed.data.message) return;
  const message = parsed.data.message;
  const { chat, from } = message;
  const address = String(chat.id);
  const id = `${address}:${message.message_id}`;
  const isGroup = chat.type !== 'private';
  const text = (message.text ?? message.caption ?? '').replaceAll('\0', ' ').trim();
  const addressed =
    !isGroup ||
    String(message.reply_to_message?.from?.id) === channel.address ||
    Boolean(
      channel.label &&
        text
          .split(/[^\p{L}\p{N}_@]+/u)
          .some((word) => word.toLowerCase() === `@${channel.label?.toLowerCase()}`),
    );
  const media =
    message.voice ?? message.audio ?? message.photo?.at(-1) ?? message.document ?? message.sticker;
  if (!text && !media) return;

  const mime = message.photo
    ? 'image/jpeg'
    : message.sticker
      ? 'image/webp'
      : message.voice
        ? 'audio/ogg'
        : 'application/octet-stream';
  const attachment =
    media && addressed
      ? await credentials.seal(
          secretScope(channel, `inbox:${id}`),
          JSON.stringify({
            kind: 'telegram',
            fileId: media.file_id,
            mediaType: media.mime_type?.split(';')[0] ?? mime,
            filename: media.file_name ?? `Telegram attachment.${mime.split('/')[1]}`,
            length: media.file_size ?? 0,
          }),
        )
      : undefined;
  return {
    id,
    address,
    text,
    addressed,
    attachment,
    scope: isGroup ? 'group' : 'direct',
    handle: from?.username,
    title: isGroup ? chat.title : (from?.first_name ?? from?.username),
    sender: from?.first_name ?? from?.username,
  };
}

export async function fetchTelegramFile(
  channel: ChannelRow,
  fileId: File['file_id'],
  signal: AbortSignal,
) {
  const { token } = await config(channel);
  const { file_path: path } = await bot(
    token,
    'getFile',
    { file_id: fileId },
    z.object({
      file_path: z
        .string()
        .regex(/^[\w.-]+(?:\/[\w.-]+)*$/)
        .refine((value) => !value.split('/').includes('..')),
    }),
    signal,
  );
  const response = await fetch(`${origin}/file/bot${token}/${path}`, { redirect: 'error', signal });
  if (!response.ok || !response.body) throw new ChannelError(502, 'Telegram file is unavailable.');
  return response.body;
}

export async function telegramText(
  channel: ChannelRow,
  address: string,
  text: string,
  signal: AbortSignal,
) {
  const { token } = await config(channel);
  for (const part of text.match(/[\s\S]{1,3800}/gu) ?? []) {
    await bot(
      token,
      'sendMessage',
      { chat_id: address, text: part },
      z.object({ message_id: z.number() }),
      signal,
    );
  }
}

export async function telegramMedia(
  channel: ChannelRow,
  address: string,
  input: { content: Buffer; mimeType: string; name: string },
  signal: AbortSignal,
) {
  const { token } = await config(channel);
  const [method, field] = input.mimeType.startsWith('image/')
    ? ['sendPhoto', 'photo']
    : input.mimeType.startsWith('audio/')
      ? ['sendVoice', 'voice']
      : ['sendDocument', 'document'];
  const data = new FormData();
  data.set('chat_id', address);
  data.set(field, new Blob([Uint8Array.from(input.content)], { type: input.mimeType }), input.name);
  await bot(token, method, data, z.object({ message_id: z.number() }), signal);
}

export async function telegramTyping(channel: ChannelRow, address: string, signal: AbortSignal) {
  const { token } = await config(channel);
  await bot(
    token,
    'sendChatAction',
    { chat_id: address, action: 'typing' },
    z.literal(true),
    signal,
  );
}

export async function telegramPhoto(
  channel: ChannelRow,
  address: string,
  group: boolean,
  signal: AbortSignal,
) {
  const { token } = await config(channel);
  if (group) {
    const chat = await bot(
      token,
      'getChat',
      { chat_id: address },
      z.object({
        photo: z.object({ small_file_id: z.string() }).optional(),
      }),
      signal,
    );
    return chat.photo ? fetchTelegramFile(channel, chat.photo.small_file_id, signal) : undefined;
  }
  const photos = await bot(
    token,
    'getUserProfilePhotos',
    { user_id: address, limit: 1 },
    z.object({ photos: z.array(z.array(file)) }),
    signal,
  );
  const photo = photos.photos[0]?.[0];
  return photo ? fetchTelegramFile(channel, photo.file_id, signal) : undefined;
}
