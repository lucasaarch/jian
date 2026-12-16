/** Local personal WhatsApp plugin management. */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { config } from '#gateway/config.js';
import { ChannelError, connectionSchema } from '#gateway/features/channels/protocol.js';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import {
  disconnectPersonalWhatsApp,
  linkPersonalWhatsApp,
  readPersonalConnection,
} from '#gateway/features/plugins/whatsapp/account.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

const agent = z.object({ agentId: z.uuid() });
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema, 409: errorResponseSchema };
async function local<T>(
  reply: FastifyReply,
  tenantId: string | null,
  operation: (tenantId: string) => Promise<T>,
) {
  if (config.TENANCY_MODE !== 'local' || tenantId !== 'local')
    return reply.code(401).send(httpError.unauthorized);
  reply.header('Cache-Control', 'no-store');
  try {
    return await operation(tenantId);
  } catch (error) {
    if (error instanceof TurnError && error.status === 404)
      return reply.code(404).send(httpError.notFound);
    if (error instanceof ChannelError && error.status === 409)
      return reply.code(409).send({ error: error.message });
    throw error;
  }
}

const personal = {
  'x-jian-desktop': 'local',
  params: agent,
  response: { ...errors, 200: connectionSchema },
};
const personalGet = { ...personal, operationId: 'getPersonalWhatsApp' };
const personalConnect = { ...personal, operationId: 'connectPersonalWhatsApp' };
const personalDisconnect = { ...personal, operationId: 'disconnectPersonalWhatsApp' };
const personalGetHandler: RouteHandler<typeof personalGet> = (req, reply) =>
  local(reply, req.tenantId, (tenantId) => readPersonalConnection({ ...req.params, tenantId }));
const personalConnectHandler: RouteHandler<typeof personalConnect> = (req, reply) =>
  local(reply, req.tenantId, (tenantId) => linkPersonalWhatsApp({ ...req.params, tenantId }));
const personalDisconnectHandler: RouteHandler<typeof personalDisconnect> = (req, reply) =>
  local(reply, req.tenantId, (tenantId) => disconnectPersonalWhatsApp({ ...req.params, tenantId }));

export const personalWhatsAppEndpoints = {
  get: { schema: personalGet, handler: personalGetHandler },
  connect: { schema: personalConnect, handler: personalConnectHandler },
  disconnect: { schema: personalDisconnect, handler: personalDisconnectHandler },
};
