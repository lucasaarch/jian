/** The Desktop returns an Inspector command result to the persisted pending call. */
import { z } from 'zod';
import { browserCommandSchema } from '#gateway/features/browser/protocol.js';
import { claimChannelBrowserRequest } from '#gateway/features/channels/browser.js';
import {
  claimBrowserRequest,
  receiveBrowserResult,
} from '#gateway/features/conversations/tool-steps.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const schema = {
  operationId: 'answerBrowserRequest',
  summary: 'Answer a pending Inspector browser request on an active chat stream',
  params: z.object({ id: z.uuid(), conversationId: z.uuid() }),
  body: z.object({
    requestId: z.uuid(),
    reply: z.union([
      z.strictObject({ result: z.string().max(20_000) }),
      z.strictObject({ error: z.string().max(1_000) }),
    ]),
  }),
  response: {
    ...tenantRouteErrorResponses,
    200: z.object({ accepted: z.boolean() }),
    404: errorResponseSchema,
  },
};

const handler: RouteHandler<typeof schema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const accepted = await receiveBrowserResult(
    {
      tenantId: request.tenantId,
      agentId: request.params.id,
      conversationId: request.params.conversationId,
    },
    request.body.requestId,
    { output: request.body.reply, isError: 'error' in request.body.reply },
  );
  if (!accepted) return reply.code(404).send(httpError.notFound);
  return { accepted: true };
};

export const answerBrowserEndpoint = { schema, handler };

const claimSchema = {
  operationId: 'claimBrowserRequest',
  summary: 'Reserve a pending Inspector command before executing it in the Desktop',
  params: schema.params,
  body: schema.body.pick({ requestId: true }),
  response: { ...tenantRouteErrorResponses, 200: z.object({ claimed: z.boolean() }) },
};

const claim: RouteHandler<typeof claimSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return {
    claimed: await claimBrowserRequest(
      {
        tenantId: request.tenantId,
        agentId: request.params.id,
        conversationId: request.params.conversationId,
      },
      request.body.requestId,
    ),
  };
};

export const claimBrowserEndpoint = { schema: claimSchema, handler: claim };

const channelParams = z.object({ agentId: z.uuid(), conversationId: z.uuid() });
const claimChannel = {
  operationId: 'claimChannelBrowser',
  params: channelParams,
  response: {
    ...tenantRouteErrorResponses,
    200: z.object({
      request: z
        .object({
          type: z.literal('browser-request'),
          requestId: z.uuid(),
          conversationId: z.uuid(),
          command: browserCommandSchema,
        })
        .nullable(),
    }),
  },
};
const answerChannel = { ...schema, operationId: 'answerChannelBrowser', params: channelParams };
const claimChannelHandler: RouteHandler<typeof claimChannel> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return {
    request: await claimChannelBrowserRequest({ tenantId: request.tenantId, ...request.params }),
  };
};
const answerChannelHandler: RouteHandler<typeof answerChannel> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const accepted = await receiveBrowserResult(
    { tenantId: request.tenantId, ...request.params },
    request.body.requestId,
    { output: request.body.reply, isError: 'error' in request.body.reply },
  );
  if (!accepted) return reply.code(404).send(httpError.notFound);
  return { accepted };
};
export const channelBrowserEndpoints = {
  claim: { schema: claimChannel, handler: claimChannelHandler },
  answer: { schema: answerChannel, handler: answerChannelHandler },
};
