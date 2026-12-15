import { z } from 'zod';

export const channelTypeSchema = z.enum(['api', 'telegram', 'whatsapp', 'email']);
export const channelSchema = z.object({
  id: z.uuid(),
  type: channelTypeSchema,
  address: z.string().nullable(),
  handle: z.string().nullable(),
  enabled: z.boolean(),
  allowAllContacts: z.boolean(),
  createdAt: z.iso.datetime(),
  webhookPath: z.string().nullable(),
});
const secret = z.string().trim().min(16).max(512);
export const connectChannelSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('api') }),
  z.strictObject({
    type: z.literal('telegram'),
    botToken: z.string().regex(/^\d+:[A-Za-z0-9_-]{15,100}$/),
    webhookBaseUrl: z.url({ protocol: /^https$/ }).refine((value) => {
      const url = URL.parse(value);
      return url?.pathname === '/' && !url.username && !url.password && !url.search && !url.hash;
    }, 'Use an HTTPS origin for the webhook.'),
  }),
  z.strictObject({ type: z.literal('whatsapp') }),
  z.strictObject({
    type: z.literal('email'),
    address: z.email().max(254),
    apiKey: secret,
    webhookSecret: secret,
    inboundProvider: z.enum(['resend', 'cloudflare']).optional(),
  }),
]);
export const channelPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  allowAllContacts: z.boolean().optional(),
});
export const connectionSchema = z.object({
  status: z.enum(['disconnected', 'connecting', 'qr', 'connected', 'error']),
  accountId: z.string().nullable(),
  qr: z.string().nullable(),
  retrying: z.boolean().optional(),
  error: z.string().nullable(),
});
export const contactSchema = z.object({
  id: z.uuid(),
  channelId: z.uuid(),
  personId: z.uuid().nullable(),
  isOwner: z.boolean(),
  scope: z.enum(['direct', 'group']),
  address: z.string(),
  title: z.string().nullable(),
  status: z.enum(['pending', 'approved', 'blocked']),
  aiEnabled: z.boolean(),
  conversationId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export const contactPatchSchema = z.strictObject({
  linkTo: z.uuid().nullable().optional(),
  isOwner: z.boolean().optional(),
  status: contactSchema.shape.status.optional(),
  aiEnabled: z.boolean().optional(),
});
export const incomingSchema = z.object({
  id: z.string().min(1).max(512),
  address: z.string().min(1).max(320),
  actor: z.string().min(1).max(320),
  title: z.string().max(200).optional(),
  scope: contactSchema.shape.scope,
  addressed: z.boolean(),
  text: z.string().max(16_000),
  media: z
    .object({ version: z.literal(1), iv: z.string(), ciphertext: z.string(), tag: z.string() })
    .optional(),
  subject: z.string().max(500).optional(),
  messageId: z.string().max(500).optional(),
});
export const apiIngressSchema = z.strictObject({
  id: incomingSchema.shape.id,
  address: incomingSchema.shape.address,
  actor: incomingSchema.shape.actor.optional(),
  title: incomingSchema.shape.title,
  scope: incomingSchema.shape.scope,
  mentioned: z.boolean().optional(),
  replyToAgent: z.boolean().optional(),
  text: incomingSchema.shape.text.min(1),
});

export type Channel = z.infer<typeof channelSchema>;
export type ChannelType = z.infer<typeof channelTypeSchema>;
export type ConnectChannel = z.infer<typeof connectChannelSchema>;
export type ChannelPatch = z.infer<typeof channelPatchSchema>;
export type ChannelConnection = z.infer<typeof connectionSchema>;
export type Contact = z.infer<typeof contactSchema>;
export type ContactPatch = z.infer<typeof contactPatchSchema>;
export type Incoming = z.infer<typeof incomingSchema>;

export type AgentScope = { tenantId: string; agentId: string };
export type ChannelScope = AgentScope & { channelId: string };

export class ChannelError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}
