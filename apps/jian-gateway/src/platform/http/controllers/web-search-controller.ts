import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type WebSearch, webSearchProviders } from '#gateway/core/web-search/web-search.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';

const path = '/v1/web-search';
const provider = z.enum(webSearchProviders);
const status = z.object({ providers: z.array(provider) });
const schema = {
  tags: ['Web Search'],
  security: [{ bearerAuth: [] }],
  response: { 200: status, ...tenantRouteErrorResponses },
};

export class WebSearchController implements HttpController {
  private readonly webSearch: WebSearch;

  constructor({ webSearch }: { webSearch: WebSearch }) {
    this.webSearch = webSearch;
  }

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      path,
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'getWebSearch',
          summary: 'Read the web search connection',
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.webSearch.status(request.tenantId);
      },
    );
    routes.put(
      path,
      {
        bodyLimit: 2048,
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'connectWebSearch',
          summary: 'Configure the web search provider for the tenant',
          body: z.strictObject({
            provider,
            apiKey: z
              .string()
              .trim()
              .max(512)
              .regex(/^[!-~]+$/),
          }),
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.webSearch.connect(request.tenantId, request.body);
      },
    );
    routes.delete(
      `${path}/:provider`,
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'disconnectWebSearch',
          summary: 'Remove the web search connection',
          params: z.object({ provider }),
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.webSearch.disconnect(request.tenantId, request.params.provider);
      },
    );
  }
}
