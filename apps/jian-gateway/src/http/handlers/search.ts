import { z } from 'zod';
import {
  connectWebSearch,
  disconnectWebSearch,
  webSearchProvider,
  webSearchStatus,
} from '#gateway/features/search/search.js';
import { httpError, type RouteHandler, tenantRouteErrorResponses } from '../contracts.js';

const response = {
  200: z.object({ providers: z.array(webSearchProvider) }),
  ...tenantRouteErrorResponses,
};
const getSchema = {
  operationId: 'getWebSearch',
  summary: 'Read the web search connection',
  response,
};
const connectSchema = {
  operationId: 'connectWebSearch',
  summary: 'Configure the web search provider for the tenant',
  response,
  body: z.strictObject({
    provider: webSearchProvider,
    apiKey: z
      .string()
      .trim()
      .max(512)
      .regex(/^[!-~]+$/),
  }),
};
const disconnectSchema = {
  operationId: 'disconnectWebSearch',
  summary: 'Remove the web search connection',
  response,
  params: z.object({ provider: webSearchProvider }),
};
const get: RouteHandler<typeof getSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return webSearchStatus(request.tenantId);
};
const connect: RouteHandler<typeof connectSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return connectWebSearch(request.tenantId, request.body.provider, request.body.apiKey);
};
const disconnect: RouteHandler<typeof disconnectSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return disconnectWebSearch(request.tenantId, request.params.provider);
};
export const searchEndpoints = {
  get: { schema: getSchema, handler: get },
  connect: { schema: connectSchema, handler: connect },
  disconnect: { schema: disconnectSchema, handler: disconnect },
};
