import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ChannelError, type Incoming, incomingSchema } from '#gateway/core/channels/channel.js';

export type ChannelCredentials =
  | { type: 'telegram'; botToken: string; hookSecret: string }
  | {
      type: 'email';
      apiKey: string;
      webhookSecret: string;
      inboundProvider: 'resend' | 'cloudflare';
    };

type Headers = Readonly<Record<string, string | string[] | undefined>>;
export function single(value: Headers[string]): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
export function equalSecret(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const provided = Buffer.from(actual);
  const stored = Buffer.from(expected);
  return provided.length === stored.length && timingSafeEqual(provided, stored);
}

function svixSigned(raw: Buffer, headers: Headers, secret: string, now: number): boolean {
  const id = single(headers['svix-id']);
  const timestamp = single(headers['svix-timestamp']);
  const signature = single(headers['svix-signature']);
  if (
    !id ||
    id.length > 200 ||
    !timestamp ||
    !/^\d{1,12}$/.test(timestamp) ||
    !signature ||
    signature.length > 2000 ||
    Math.abs(now / 1000 - Number(timestamp)) > 300
  )
    return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (key.length < 16) return false;
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(raw)
    .digest('base64');
  return signature
    .split(' ')
    .some((entry) => entry.startsWith('v1,') && equalSecret(entry.slice(3), expected));
}

function cloudflareSigned(raw: Buffer, headers: Headers, secret: string, now: number): boolean {
  const timestamp = single(headers['x-jian-timestamp']);
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300)
    return false;
  const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
  return equalSecret(single(headers['x-jian-signature']), signature);
}

function bareAddress(input: string): string | undefined {
  const address = (/<([^<>]+)>\s*$/.exec(input)?.[1] ?? input).trim().toLowerCase();
  return z.email().safeParse(address).success ? address : undefined;
}
function subjectHeader(value: string, max: number) {
  return value
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, max);
}
function mailReference(value: string | undefined): string | undefined {
  return value && /^<[^<>\s\p{Cc}]{1,498}>$/u.test(value) ? value : undefined;
}
const telegramIdentity = z.object({ id: z.number().int(), username: z.string().optional() });
const telegramPut = z.object({
  update_id: z.number().int(),
  message: z
    .object({
      message_id: z.number().int(),
      text: z.string().optional(),
      from: z
        .object({
          id: z.number().int(),
          first_name: z.string().optional(),
          is_bot: z.boolean().optional(),
        })
        .optional(),
      chat: z.object({
        id: z.number().int(),
        type: z.enum(['private', 'group', 'supergroup']),
        title: z.string().optional(),
      }),
      entities: z
        .array(
          z.object({
            type: z.string(),
            offset: z.number().int().nonnegative(),
            length: z.number().int().positive(),
          }),
        )
        .optional(),
      reply_to_message: z.object({ from: telegramIdentity.optional() }).optional(),
    })
    .optional(),
});
export function telegramIncoming(
  input: unknown,
  address: string | null,
  handle: string | null,
): Incoming | null {
  const parsed = telegramPut.safeParse(input).data;
  const message = parsed?.message;
  if (!parsed || !message?.text?.trim() || !message.from || message.from.is_bot) return null;
  const group = message.chat.type !== 'private';
  const text = message.text;
  const alias = handle?.toLowerCase();
  const mentioned =
    alias &&
    message.entities?.some(
      ({ type, offset, length }) =>
        (type === 'mention' && text.slice(offset, offset + length).toLowerCase() === `@${alias}`) ||
        (type === 'bot_command' &&
          text
            .slice(offset, offset + length)
            .toLowerCase()
            .endsWith(`@${alias}`)),
    );
  const addressed =
    !group || Boolean(mentioned) || String(message.reply_to_message?.from?.id) === address;
  return (
    incomingSchema.safeParse({
      id: String(parsed.update_id),
      address: String(message.chat.id),
      actor: String(message.from.id),
      title: (group ? message.chat.title : message.from.first_name)?.slice(0, 200),
      scope: group ? 'group' : 'direct',
      addressed,
      text: text.slice(0, 16000),
    }).data ?? null
  );
}

const resendNotice = z.object({
  type: z.literal('email.received'),
  data: z.object({
    email_id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
    to: z.array(z.string()).max(100),
  }),
});
const receivedMail = z.object({
  from: z.string().max(500),
  to: z.array(z.string()).max(100),
  text: z.string().nullish(),
  subject: z.string().nullish(),
  message_id: z.string().optional(),
});
const forwardedMail = receivedMail.extend({ id: z.string().min(1).max(512) });
function mailIncoming(
  id: string,
  mail: z.infer<typeof receivedMail>,
  recipient: string,
): Incoming | null {
  if (!mail.to.some((address) => bareAddress(address) === recipient)) return null;
  const sender = bareAddress(mail.from);
  if (!sender || sender === recipient || !mail.text?.trim()) return null;
  return {
    id,
    address: sender,
    actor: sender,
    scope: 'direct',
    addressed: true,
    text: mail.text.trim().slice(0, 16000),
    subject: subjectHeader(mail.subject ?? '', 500),
    messageId: mailReference(mail.message_id),
  };
}

export class WebChannelTransports {
  constructor(private readonly fetcher = fetch) {}

  private async json(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    try {
      const timeout = AbortSignal.timeout(12_000);
      const response = await this.fetcher(url, {
        ...init,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) throw new ChannelError(502, 'The channel provider rejected the request.');
      return await response.json();
    } catch (error) {
      if (error instanceof ChannelError) throw error;
      throw new ChannelError(502, 'Could not reach the channel provider.');
    }
  }

  async telegram(
    token: string,
    method:
      | 'getMe'
      | 'setWebhook'
      | 'deleteWebhook'
      | 'sendChatAction'
      | 'sendMessage'
      | 'getUserProfilePhotos'
      | 'getFile'
      | 'getChat',
    body = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const result = z.object({ ok: z.boolean(), result: z.unknown() }).safeParse(
      await this.json(
        `https://api.telegram.org/bot${token}/${method}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
        signal,
      ),
    );
    if (!result.data?.ok) throw new ChannelError(502, 'Telegram rejected the request.');
    return result.data.result;
  }

  async telegramPhotoUrl(
    token: string,
    chatId: string,
    actorId: string,
    group: boolean,
    signal: AbortSignal,
  ) {
    const fileId = group
      ? z
          .object({ photo: z.object({ small_file_id: z.string() }).optional() })
          .parse(await this.telegram(token, 'getChat', { chat_id: chatId }, signal)).photo
          ?.small_file_id
      : z
          .object({ photos: z.array(z.array(z.object({ file_id: z.string() }))) })
          .parse(
            await this.telegram(
              token,
              'getUserProfilePhotos',
              { user_id: Number(actorId), limit: 1 },
              signal,
            ),
          ).photos[0]?.[0]?.file_id;
    if (!fileId) return;
    const { file_path } = z
      .object({ file_path: z.string().regex(/^[a-z0-9_-]+\/[a-z0-9_-]+\.jpe?g$/i) })
      .parse(await this.telegram(token, 'getFile', { file_id: fileId }, signal));
    return `https://api.telegram.org/file/bot${token}/${file_path}`;
  }

  async preview(url: string, signal: AbortSignal) {
    const response = await this.fetcher(url, { redirect: 'error', signal });
    const reader = response.body?.getReader();
    if (!reader || !response.ok) {
      await reader?.cancel();
      throw new ChannelError(502, 'Could not download the contact photo.');
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 96 * 1024) throw new ChannelError(502, 'Contact photo exceeds the size limit.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    const bytes = Buffer.concat(chunks);
    if (
      bytes[0] !== 255 ||
      bytes[1] !== 216 ||
      bytes[2] !== 255 ||
      bytes.at(-2) !== 255 ||
      bytes.at(-1) !== 217
    )
      throw new ChannelError(502, 'Invalid contact photo.');
    return `data:image/jpeg;base64,${bytes.toString('base64')}`;
  }

  async telegramIdentity(token: string) {
    const result = telegramIdentity.safeParse(await this.telegram(token, 'getMe'));
    if (!result.success) throw new ChannelError(502, 'Telegram did not return the bot account.');
    return { address: String(result.data.id), handle: result.data.username ?? null };
  }

  async receiveEmail(
    credential: Extract<ChannelCredentials, { type: 'email' }>,
    raw: Buffer,
    headers: Headers,
    recipient: string,
    now = Date.now(),
  ): Promise<Incoming | null> {
    const resend = credential.inboundProvider === 'resend';
    const signed = resend
      ? svixSigned(raw, headers, credential.webhookSecret, now)
      : cloudflareSigned(raw, headers, credential.webhookSecret, now);
    if (!signed) throw new ChannelError(401, 'Invalid webhook signature.');
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ChannelError(400, 'Invalid email webhook body.');
    }
    if (!resend) {
      const mail = forwardedMail.safeParse(payload).data;
      return mail ? mailIncoming(mail.id, mail, recipient) : null;
    }
    const notice = resendNotice.safeParse(payload).data;
    if (!notice?.data.to.some((address) => bareAddress(address) === recipient)) return null;
    const mail = receivedMail.safeParse(
      await this.json(`https://api.resend.com/emails/receiving/${notice.data.email_id}`, {
        headers: { authorization: `Bearer ${credential.apiKey}` },
      }),
    ).data;
    return mail ? mailIncoming(notice.data.email_id, mail, recipient) : null;
  }

  async sendEmail(
    apiKey: string,
    from: string,
    to: string,
    text: string,
    deliveryId: string,
    thread: { subject: string; messageId?: string } | undefined,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const messageId = mailReference(thread?.messageId);
    const subject = subjectHeader(thread?.subject || 'Message from Jian', 500);
    const result = z.object({ id: z.string() }).safeParse(
      await this.json(
        'https://api.resend.com/emails',
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'Idempotency-Key': deliveryId,
          },
          body: JSON.stringify({
            from,
            to: [to],
            text,
            subject: thread && !/^re:/i.test(subject) ? `Re: ${subject}` : subject,
            ...(messageId ? { headers: { 'In-Reply-To': messageId, References: messageId } } : {}),
          }),
        },
        signal,
      ),
    );
    return result.data?.id ?? null;
  }
}
