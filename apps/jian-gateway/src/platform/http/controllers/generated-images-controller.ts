import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  type GeneratedImageStore,
  generatedImageTypes,
  type ImageGenerationGateway,
} from '#gateway/core/images/generate-image.js';
import { imageProviders } from '#gateway/core/images/image-models.js';
import { ProviderAccountSelectionError } from '#gateway/core/llm/ports.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

export class GeneratedImagesController implements HttpController {
  private readonly images: GeneratedImageStore;

  private readonly gateway: ImageGenerationGateway;

  constructor({
    generatedImageStore,
    imageGenerationGateway,
  }: {
    generatedImageStore: GeneratedImageStore;
    imageGenerationGateway: ImageGenerationGateway;
  }) {
    this.images = generatedImageStore;
    this.gateway = imageGenerationGateway;
  }

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      '/v1/llm/image-models',
      {
        schema: {
          tags: ['Images'],
          security: [{ bearerAuth: [] }],
          'x-jian-desktop': 'gateway',
          operationId: 'listImageModels',
          summary: 'List supported image models for an active provider account',
          querystring: z.object({ provider: z.enum(imageProviders), accountId: z.uuid() }),
          response: {
            200: z.array(z.object({ id: z.string(), label: z.string() })),
            ...tenantRouteErrorResponses,
            409: errorResponseSchema,
            502: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const { provider, accountId } = request.query;
          return [...(await this.gateway.listImageModels(request.tenantId, provider, accountId))];
        } catch (error) {
          if (error instanceof ProviderAccountSelectionError) {
            return reply.code(409).send({ error: error.message });
          }
          return reply.code(502).send({ error: 'Could not load image models from the provider.' });
        }
      },
    );
    routes.get(
      '/v1/media/images/:id',
      {
        schema: {
          tags: ['Images'],
          security: [{ bearerAuth: [] }],
          'x-jian-desktop': 'gateway',
          'x-jian-desktop-media': 'image',
          operationId: 'getGeneratedImage',
          summary: 'Read an image generated for a conversation',
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.string().meta({
              content: Object.fromEntries(
                generatedImageTypes.map((mime) => [
                  mime,
                  { schema: { type: 'string', format: 'binary' } },
                ]),
              ),
            }),
            404: errorResponseSchema,
            ...tenantRouteErrorResponses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const image = await this.images.read(request.tenantId, request.params.id);
        if (!image) return reply.code(404).send(httpError.notFound);
        const binaryReply: FastifyReply = reply;
        return binaryReply
          .type(image.mimeType)
          .header('cache-control', 'private, no-store')
          .header('x-content-type-options', 'nosniff')
          .send(Buffer.from(image.bytes));
      },
    );
  }
}
