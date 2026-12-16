/** Scoped channel administration, personal linking and Telegram webhook ingress. */

import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { db } from '#gateway/database/default.js';
import {
  connectChannel,
  disconnectChannel,
  listChannels,
  patchChannel,
  readConnection,
  setConnection,
} from '#gateway/features/channels/connections.js';
import {
  acceptIncoming,
  contactAvatar,
  listContacts,
  patchContact,
} from '#gateway/features/channels/contacts.js';
import {
  ChannelError,
  channelPatchSchema,
  channelSchema,
  connectChannelSchema,
  connectionSchema,
  contactPatchSchema,
  contactSchema,
} from '#gateway/features/channels/protocol.js';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import { decodeTelegramMessage } from '#gateway/features/transports/telegram.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';
import { communicationConnections } from '#gateway/schema.js';

const agent = z.object({ agentId: z.uuid() });
const channel = agent.extend({ channelId: z.uuid() });
const contact = agent.extend({ contactId: z.uuid() });
const webhook = z.object({ channelId: z.uuid() });
const errors = {
  ...tenantRouteErrorResponses,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
  429: errorResponseSchema,
  502: errorResponseSchema,
  503: errorResponseSchema,
};
const list = {
  operationId: 'listChannels',
  params: agent,
  response: { ...errors, 200: z.array(channelSchema) },
};
const connect = {
  operationId: 'connectChannel',
  params: agent,
  body: connectChannelSchema,
  response: { ...errors, 201: z.object({ channel: channelSchema, token: z.string().optional() }) },
};
const patch = {
  operationId: 'updateChannel',
  params: channel,
  body: channelPatchSchema,
  response: { ...errors, 200: channelSchema },
};
const remove = {
  operationId: 'disconnectChannel',
  params: channel,
  response: { ...errors, 204: z.null() },
};
const connection = { params: channel, response: { ...errors, 200: connectionSchema } };
const get = { ...connection, operationId: 'getChannelConnection' };
const restart = { ...connection, operationId: 'restartChannelConnection' };
const stop = { ...connection, operationId: 'stopChannelConnection' };
const contacts = {
  operationId: 'listContacts',
  params: agent,
  response: { ...errors, 200: z.array(contactSchema) },
};
const changeContact = {
  operationId: 'updateContact',
  params: contact,
  body: contactPatchSchema,
  response: { ...errors, 200: contactSchema },
};
const avatar = {
  operationId: 'getContactAvatar',
  params: contact,
  response: { ...errors, 200: z.object({ avatar: z.string().nullable(), pending: z.boolean() }) },
};
const telegram = {
  operationId: 'receiveTelegramWebhook',
  params: webhook,
  tags: ['Channel webhooks'],
  response: { ...errors, 202: z.object({ accepted: z.literal(true) }) },
};

async function result<T>(reply: FastifyReply, operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ChannelError)
      return reply.code(error.status).send({ error: error.message });
    if (error instanceof TurnError && (error.status === 400 || error.status === 404))
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

async function scoped<T>(
  reply: FastifyReply,
  tenantId: string | null,
  operation: (tenantId: string) => Promise<T>,
) {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  return result(reply, () => operation(tenantId));
}

const listHandler: RouteHandler<typeof list> = (req, reply) =>
  scoped(reply, req.tenantId, (tenantId) => listChannels({ ...req.params, tenantId }));
const connectHandler: RouteHandler<typeof connect> = (req, reply) =>
  scoped(reply, req.tenantId, async (tenantId) =>
    reply
      .header('Cache-Control', 'no-store')
      .code(201)
      .send(await connectChannel({ ...req.params, tenantId }, req.body)),
  );
const patchHandler: RouteHandler<typeof patch> = (req, reply) =>
  scoped(reply, req.tenantId, (tenantId) => patchChannel({ ...req.params, tenantId }, req.body));
const removeHandler: RouteHandler<typeof remove> = (req, reply) =>
  scoped(reply, req.tenantId, async (tenantId) => {
    await disconnectChannel({ ...req.params, tenantId });
    return reply.code(204).send(null);
  });
const getHandler: RouteHandler<typeof get> = (req, reply) =>
  scoped(reply.header('Cache-Control', 'no-store'), req.tenantId, (tenantId) =>
    readConnection({ ...req.params, tenantId }),
  );
const restartHandler: RouteHandler<typeof restart> = (req, reply) =>
  scoped(reply.header('Cache-Control', 'no-store'), req.tenantId, (tenantId) =>
    setConnection({ ...req.params, tenantId }, true),
  );
const stopHandler: RouteHandler<typeof stop> = (req, reply) =>
  scoped(reply.header('Cache-Control', 'no-store'), req.tenantId, (tenantId) =>
    setConnection({ ...req.params, tenantId }, false),
  );
const listContactHandler: RouteHandler<typeof contacts> = (req, reply) =>
  scoped(reply, req.tenantId, (tenantId) => listContacts({ ...req.params, tenantId }));
const patchContactHandler: RouteHandler<typeof changeContact> = (req, reply) =>
  scoped(reply, req.tenantId, (tenantId) => patchContact({ ...req.params, tenantId }, req.body));
const avatarHandler: RouteHandler<typeof avatar> = (req, reply) =>
  scoped(reply.header('Cache-Control', 'no-store'), req.tenantId, (tenantId) =>
    contactAvatar({ ...req.params, tenantId }),
  );
const telegramHandler: RouteHandler<typeof telegram> = (req, reply) =>
  result(reply, async () => {
    const [row] = await db
      .select()
      .from(communicationConnections)
      .where(
        and(
          eq(communicationConnections.id, req.params.channelId),
          gatewayTenantScope(communicationConnections.tenantId),
          eq(communicationConnections.type, 'telegram'),
          eq(communicationConnections.personal, false),
        ),
      );
    if (!row) return reply.code(404).send(httpError.notFound);
    const header = req.headers['x-telegram-bot-api-secret-token'];
    const incoming = await decodeTelegramMessage(
      row,
      typeof header === 'string' ? header : undefined,
      req.body,
    );
    if (incoming) await acceptIncoming(row, incoming);
    return reply.code(202).send({ accepted: true });
  });

export const channelEndpoints = {
  list: { schema: list, handler: listHandler },
  connect: { schema: connect, handler: connectHandler },
  patch: { schema: patch, handler: patchHandler },
  remove: { schema: remove, handler: removeHandler },
  get: { schema: get, handler: getHandler },
  restart: { schema: restart, handler: restartHandler },
  stop: { schema: stop, handler: stopHandler },
  contacts: { schema: contacts, handler: listContactHandler },
  changeContact: { schema: changeContact, handler: patchContactHandler },
  avatar: { schema: avatar, handler: avatarHandler },
  telegram: { schema: telegram, handler: telegramHandler },
};
