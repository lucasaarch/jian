/**
 * Publishes the Gateway's OpenAPI document. Fastify validates the routes, and
 * this module describes SSE frames that leave Fastify as raw response streams.
 */
import swagger from '@fastify/swagger';
import { jsonSchemaTransform } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { turnEventSchema } from '../features/conversations/turn-protocol.js';
import { gatewayEventSchema } from '../features/events/feed.js';

const turnStreamDescription = 'Server-sent events. Each data frame carries a LlmStreamEvent.';
const streamDescriptions = new Map([
  [
    'followGatewayEvents',
    'Server-sent events. Each data frame carries a GatewayEvent and its cursor as the SSE id.',
  ],
  ['streamConversation', turnStreamDescription],
  ['streamAgentChat', turnStreamDescription],
  ['followConversationTurn', turnStreamDescription],
]);

export function registerGatewayOpenApi(http: FastifyInstance) {
  http.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Jian Gateway API', version: '0.1.0' },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      },
    },
    transform: jsonSchemaTransform,
    transformObject(document) {
      if ('swaggerObject' in document) return document.swaggerObject;

      const { openapiObject } = document;
      openapiObject.components ??= {};
      openapiObject.components.schemas ??= {};
      Object.assign(openapiObject.components.schemas, {
        GatewayEvent: z.toJSONSchema(gatewayEventSchema),
        LlmStreamEvent: z.toJSONSchema(turnEventSchema),
      });

      for (const path of Object.values(openapiObject.paths ?? {})) {
        for (const operation of [path?.get, path?.post]) {
          if (!operation?.operationId) continue;

          const description = streamDescriptions.get(operation.operationId);
          const response = operation.responses?.['200'];
          if (!description || !response || !('content' in response)) continue;

          response.description = description;
          response.content = { 'text/event-stream': { schema: { type: 'string' } } };
        }
      }

      return openapiObject;
    },
  });
}
