import { z } from 'zod';
import { listChatCatalog, listImageCatalog } from '#gateway/features/models/catalog.js';
import { imageModel, imageProviders, modelResponse } from '#gateway/features/models/contracts.js';
import {
  chatModelProviders,
  ProviderSelectionError,
} from '#gateway/features/providers/accounts.js';
import { ProviderResponseError } from '#gateway/features/providers/transport.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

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

function providerFailureDetails(error: unknown) {
  if (error instanceof ProviderResponseError) {
    return { failure: 'upstream-http', upstreamStatus: error.status };
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return { failure: 'invalid-response' };
  }
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
    return { failure: 'timeout' };
  }
  if (error instanceof TypeError) return { failure: 'network' };
  return { failure: 'request-error' };
}

const listChat: RouteHandler<typeof chatSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const { provider, accountId } = request.query;

  try {
    return await listChatCatalog(request.tenantId, provider, accountId);
  } catch (error) {
    if (error instanceof ProviderSelectionError)
      return reply.code(409).send({ error: error.message });
    request.log.warn(
      { provider, ...providerFailureDetails(error) },
      'Provider model catalog could not be loaded',
    );
    return reply
      .code(502)
      .send({ error: 'Could not retrieve models from the connected provider.' });
  }
};

const listImages: RouteHandler<typeof imageSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const { provider, accountId } = request.query;

  try {
    return await listImageCatalog(request.tenantId, provider, accountId);
  } catch (error) {
    if (error instanceof ProviderSelectionError)
      return reply.code(409).send({ error: error.message });
    request.log.warn(
      { provider, ...providerFailureDetails(error) },
      'Provider image catalog could not be loaded',
    );
    return reply.code(502).send({ error: 'Could not load image models from the provider.' });
  }
};

export const modelEndpoints = {
  listLlmModels: { schema: chatSchema, handler: listChat },
  listImageModels: { schema: imageSchema, handler: listImages },
};
