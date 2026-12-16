import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  ChannelError,
  channelPatchSchema,
  channelSchema,
  connectChannelSchema,
  connectionSchema,
  contactPatchSchema,
  contactSchema,
} from '#gateway/core/channels/channel.js';
import { browserCommand } from '#gateway/core/runtime/browser-tools.js';
import { answerBrowser, claimBrowser } from '#gateway/platform/channels/channel-browser.js';
import type { ChannelService } from '#gateway/platform/channels/channel-service.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const agents = '/v1/agents/:agentId';
const channels = `${agents}/channels`;
const channel = `${channels}/:channelId`;
const connection = `${channel}/connection`;
const contacts = `${agents}/contacts`;
const contact = `${contacts}/:contactId`;
const agentParams = z.object({ agentId: z.uuid() });
const channelParams = agentParams.extend({ channelId: z.uuid() });
const contactParams = agentParams.extend({ contactId: z.uuid() });
const hookParams = z.object({ channelId: z.uuid() });
const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};
const metadata = {
  tags: ['Channels'],
  security: [{ bearerAuth: [] }],
  'x-jian-desktop': 'gateway',
};
const hookResponse = z.object({ accepted: z.literal(true) });

async function result<T>(
  reply: FastifyReply,
  operation: () => Promise<T>,
): Promise<T | FastifyReply> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ChannelError)
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

export class ChannelsController implements HttpController {
  constructor(private readonly service: ChannelService) {}

  register(app: FastifyInstance) {
    const route = app.withTypeProvider<ZodTypeProvider>();
    for (const [method, operationId] of [
      ['GET', 'getPersonalWhatsApp'],
      ['POST', 'connectPersonalWhatsApp'],
      ['DELETE', 'disconnectPersonalWhatsApp'],
    ] as const) {
      route.route({
        method,
        url: `${agents}/plugins/personal-whatsapp`,
        schema: {
          ...metadata,
          'x-jian-desktop': 'local',
          operationId,
          params: agentParams,
          response: { ...errors, 200: connectionSchema },
        },
        handler: async (request, reply) => {
          if (request.tenantId !== 'local') return reply.code(401).send(httpError.unauthorized);
          const scope = { tenantId: request.tenantId, ...request.params };
          reply.header('Cache-Control', 'no-store');
          const plugin = this.service.personalWhatsApp;
          return result(reply, () =>
            method === 'GET'
              ? plugin.status(scope)
              : method === 'POST'
                ? plugin.connect(scope)
                : plugin.disconnect(scope),
          );
        },
      });
    }
    const threadParams = agentParams.extend({ conversationId: z.uuid() });
    const browser = `${agents}/conversations/:conversationId/channel-browser`;
    route.post(
      browser,
      {
        schema: {
          ...metadata,
          operationId: 'claimChannelBrowser',
          params: threadParams,
          response: {
            ...errors,
            200: z.object({
              request: z
                .object({
                  type: z.literal('browser-request'),
                  requestId: z.uuid(),
                  conversationId: z.uuid(),
                  command: browserCommand,
                })
                .nullable(),
            }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return {
          request: await claimBrowser(this.service.store.db, {
            ...request.params,
            tenantId: request.tenantId,
          }),
        };
      },
    );
    route.post(
      `${browser}/results`,
      {
        schema: {
          ...metadata,
          operationId: 'answerChannelBrowser',
          params: threadParams,
          body: z.object({
            requestId: z.uuid(),
            reply: z.union([
              z.strictObject({ result: z.string().max(20000) }),
              z.strictObject({ error: z.string().max(1000) }),
            ]),
          }),
          response: { ...errors, 200: z.object({ accepted: z.boolean() }) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const accepted = await answerBrowser(
          this.service.store.db,
          { ...request.params, tenantId: request.tenantId },
          request.body.requestId,
          request.body.reply,
        );
        if (!accepted) return reply.code(404).send(httpError.notFound);
        return { accepted };
      },
    );
    route.get(
      channels,
      {
        schema: {
          ...metadata,
          operationId: 'listChannels',
          params: agentParams,
          response: { ...errors, 200: z.array(channelSchema) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const tenantId = request.tenantId;
        return result(reply, () => this.service.store.list({ tenantId, ...request.params }));
      },
    );
    route.post(
      channels,
      {
        schema: {
          ...metadata,
          operationId: 'connectChannel',
          params: agentParams,
          body: connectChannelSchema,
          response: {
            ...errors,
            201: z.object({ channel: channelSchema, token: z.string().optional() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const tenantId = request.tenantId;
        return result(reply, async () =>
          reply
            .header('Cache-Control', 'no-store')
            .code(201)
            .send(await this.service.connect({ tenantId, ...request.params }, request.body)),
        );
      },
    );
    route.patch(
      channel,
      {
        schema: {
          ...metadata,
          operationId: 'updateChannel',
          params: channelParams,
          body: channelPatchSchema,
          response: { ...errors, 200: channelSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const tenantId = request.tenantId;
        return result(reply, () =>
          this.service.store.patch({ tenantId, ...request.params }, request.body),
        );
      },
    );
    route.delete(
      channel,
      {
        schema: {
          ...metadata,
          operationId: 'disconnectChannel',
          params: channelParams,
          response: { ...errors, 204: z.null() },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const tenantId = request.tenantId;
        return result(reply, async () => {
          await this.service.disconnect({ tenantId, ...request.params });
          return reply.code(204).send(null);
        });
      },
    );
    for (const [method, operationId] of [
      ['GET', 'getChannelConnection'],
      ['POST', 'restartChannelConnection'],
      ['DELETE', 'stopChannelConnection'],
    ] as const) {
      route.route({
        method,
        url: connection,
        schema: {
          ...metadata,
          operationId,
          params: channelParams,
          response: { ...errors, 200: connectionSchema },
        },
        handler: async (request, reply) => {
          if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
          const scope = { tenantId: request.tenantId, ...request.params };
          reply.header('Cache-Control', 'no-store');
          return result(reply, () =>
            method === 'GET'
              ? this.service.store.connection(scope)
              : this.service.store.setConnection(scope, method === 'POST'),
          );
        },
      });
    }
    route.get(
      contacts,
      {
        schema: {
          ...metadata,
          operationId: 'listContacts',
          params: agentParams,
          response: { ...errors, 200: z.array(contactSchema) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const tenantId = request.tenantId;
        return result(reply, () =>
          this.service.store.listContacts({ tenantId, ...request.params }),
        );
      },
    );
    route.get(
      `${contact}/avatar`,
      {
        schema: {
          ...metadata,
          operationId: 'getContactAvatar',
          params: contactParams,
          response: {
            ...errors,
            200: z.object({ avatar: z.string().nullable(), pending: z.boolean() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { contactId, ...scope } = { tenantId: request.tenantId, ...request.params };
        reply.header('Cache-Control', 'no-store');
        return result(reply, () => this.service.store.contactAvatar(scope, contactId));
      },
    );
    route.patch(
      contact,
      {
        schema: {
          ...metadata,
          operationId: 'updateContact',
          params: contactParams,
          body: contactPatchSchema,
          response: { ...errors, 200: contactSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { contactId, ...scope } = { tenantId: request.tenantId, ...request.params };
        return result(reply, () => this.service.store.patchContact(scope, contactId, request.body));
      },
    );
    for (const type of ['api', 'telegram'] as const) {
      route.post(
        `/hooks/${type}/:channelId`,
        {
          bodyLimit: 256_000,
          schema: {
            tags: ['Channel webhooks'],
            params: hookParams,
            response: { ...errors, 202: hookResponse },
          },
        },
        async (request, reply) =>
          result(reply, async () => {
            await this.service.webhook(
              type,
              request.params.channelId,
              request.body,
              request.headers,
            );
            return reply.code(202).send({ accepted: true });
          }),
      );
    }
    route.get(
      '/hooks/api/:channelId',
      {
        schema: {
          tags: ['Channel webhooks'],
          params: hookParams,
          querystring: z.object({ messageId: z.string().min(1).max(512) }),
          response: {
            ...errors,
            200: z.object({
              status: z.enum(['pending', 'submitted', 'discarded']),
              text: z.string().optional(),
            }),
          },
        },
      },
      async (request, reply) =>
        result(reply, () =>
          this.service.apiMessage(
            request.params.channelId,
            request.query.messageId,
            request.headers,
          ),
        ),
    );
    // Resend signs the exact request body. Keep raw parsing local to this endpoint.
    void app.register(async (raw) => {
      raw.removeContentTypeParser('application/json');
      raw.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
        done(null, body),
      );
      raw.withTypeProvider<ZodTypeProvider>().post(
        '/hooks/email/:channelId',
        {
          bodyLimit: 256_000,
          schema: {
            tags: ['Channel webhooks'],
            params: hookParams,
            response: { ...errors, 202: hookResponse },
          },
        },
        async (request, reply) =>
          result(reply, async () => {
            await this.service.webhook(
              'email',
              request.params.channelId,
              request.body,
              request.headers,
            );
            return reply.code(202).send({ accepted: true });
          }),
      );
    });
  }
}
