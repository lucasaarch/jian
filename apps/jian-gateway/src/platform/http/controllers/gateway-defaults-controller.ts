import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { imageProviders } from '#gateway/core/images/image-models.js';
import { speechProviders } from '#gateway/core/media/speech-selection.js';
import {
  type GatewayDefaults,
  InvalidGatewayDefaultError,
} from '#gateway/core/settings/gateway-defaults.js';
import { webSearchProviders } from '#gateway/core/web-search/web-search.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';
import { liveVoiceDefault } from '#gateway/platform/http/schemas/live-voice.js';
import { providerKind } from '#gateway/platform/http/schemas/llm.js';

const path = '/v1/settings/defaults';
const defaults = z.strictObject({
  conversationModel: z
    .strictObject({
      provider: providerKind,
      accountId: z.uuid(),
      modelId: z.string().trim().min(1).max(200),
    })
    .nullable(),
  webSearchProvider: z.enum(webSearchProviders).nullable(),
  audioAccountId: z.uuid().nullable(),
  liveVoice: liveVoiceDefault.nullable(),
  speech: z
    .strictObject({
      provider: z.enum(speechProviders),
      accountId: z.uuid(),
      language: z
        .string()
        .regex(/^(?:auto|[a-z]{2,3}(?:-[A-Z]{2})?)$/)
        .optional(),
      voiceId: z
        .string()
        .trim()
        .regex(/^[a-z0-9_.-]{1,128}$/i),
    })
    .nullable(),
  imageGenerationModel: z
    .strictObject({
      provider: z.enum(imageProviders),
      accountId: z.uuid(),
      modelId: z.string().trim().min(1).max(200),
    })
    .nullable(),
});
const agentPath = '/v1/agents/:agentId/defaults';
const agentDefaults = z.object({
  inherited: defaults,
  overrides: defaults.partial(),
  effective: defaults,
});
const schema = {
  tags: ['Settings'],
  security: [{ bearerAuth: [] }],
  response: { 200: defaults, ...tenantRouteErrorResponses },
};

export class GatewayDefaultsController implements HttpController {
  private readonly gatewayDefaults: GatewayDefaults;

  constructor({ gatewayDefaults }: { gatewayDefaults: GatewayDefaults }) {
    this.gatewayDefaults = gatewayDefaults;
  }

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    const agentSchema = {
      ...schema,
      params: z.object({ agentId: z.uuid() }),
      response: {
        200: agentDefaults,
        404: z.object({ error: z.string() }),
        ...tenantRouteErrorResponses,
      },
    };
    routes.get(
      agentPath,
      {
        schema: {
          ...agentSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'getAgentDefaults',
          summary: 'Read defaults for an agent',
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const result = await this.gatewayDefaults.agentDefaults(
          request.tenantId,
          request.params.agentId,
        );
        return result ?? reply.code(404).send(httpError.notFound);
      },
    );
    routes.patch(
      agentPath,
      {
        bodyLimit: 2048,
        schema: {
          ...agentSchema,
          body: z.strictObject({
            values: defaults.partial(),
            inherit: z.array(defaults.keyof()).max(Object.keys(defaults.shape).length),
          }),
          'x-jian-desktop': 'gateway',
          operationId: 'saveAgentDefaults',
          summary: 'Update an agent’s default overrides',
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const result = await this.gatewayDefaults.saveAgentDefaults(
            request.tenantId,
            request.params.agentId,
            request.body.values,
            request.body.inherit,
          );
          return result ?? reply.code(404).send(httpError.notFound);
        } catch (error) {
          if (error instanceof InvalidGatewayDefaultError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );
    routes.get(
      path,
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'getGatewayDefaults',
          summary: 'Read tenant defaults',
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.gatewayDefaults.read(request.tenantId);
      },
    );
    routes.patch(
      path,
      {
        bodyLimit: 2048,
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'updateGatewayDefaults',
          summary: 'Update tenant defaults',
          body: defaults.partial(),
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.gatewayDefaults.update(request.tenantId, request.body);
        } catch (error) {
          if (error instanceof InvalidGatewayDefaultError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );
  }
}
