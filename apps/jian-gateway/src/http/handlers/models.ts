import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createModels, type ModelCatalog } from '#gateway/features/models/catalog.js';
import { imageModel, imageProviders, modelResponse } from '#gateway/features/models/contracts.js';
import {
  chatModelProviders,
  ProviderSelectionError,
} from '#gateway/features/providers/accounts.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

declare module 'fastify' {
  interface FastifyInstance {
    models: ModelCatalog;
  }
}

const chatSchema = {
  operationId: 'listLlmModels',
  summary: 'List models available to the active provider account',
  querystring: z.object({ provider: chatModelProviders, accountId: z.uuid().optional() }),
  response: {
    200: z.array(modelResponse),
    401: errorResponseSchema,
    409: errorResponseSchema,
    502: errorResponseSchema,
  },
};

const imageSchema = {
  operationId: 'listImageModels',
  summary: 'List supported image models for an active provider account',
  querystring: z.object({ provider: imageProviders, accountId: z.uuid() }),
  response: {
    ...tenantRouteErrorResponses,
    200: z.array(imageModel),
    409: errorResponseSchema,
    502: errorResponseSchema,
  },
};

/** Install this app's model cache and metadata cache on its Fastify instance. */
export function registerModels(server: FastifyInstance) {
  server.decorate('models', createModels(server.db, server.credentials, server.tenancyMode));
}

const listChat: RouteHandler<typeof chatSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const { provider, accountId } = request.query;

  try {
    return await request.server.models.listChat(request.tenantId, provider, accountId);
  } catch (error) {
    if (error instanceof ProviderSelectionError)
      return reply.code(409).send({ error: error.message });
    request.log.warn({ provider }, 'Provider model catalog could not be loaded');
    return reply
      .code(502)
      .send({ error: 'Could not retrieve models from the connected provider.' });
  }
};

const listImages: RouteHandler<typeof imageSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const { provider, accountId } = request.query;

  try {
    return await request.server.models.listImages(request.tenantId, provider, accountId);
  } catch (error) {
    if (error instanceof ProviderSelectionError)
      return reply.code(409).send({ error: error.message });
    request.log.warn({ provider }, 'Provider image catalog could not be loaded');
    return reply.code(502).send({ error: 'Could not load image models from the provider.' });
  }
};

export const modelEndpoints = {
  listLlmModels: { schema: chatSchema, handler: listChat },
  listImageModels: { schema: imageSchema, handler: listImages },
};
