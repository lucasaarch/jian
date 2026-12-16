import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import {
  activateProvider,
  connectProvider,
  InvalidProviderError,
  listProviders,
  providerResponse,
  reconnectProvider,
  renameProvider,
  revokeProvider,
} from '#gateway/features/providers/accounts.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';
import { providerKind, providerMode } from '#gateway/schema.js';

function endpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

const providerSchema = z.enum(providerKind.enumValues);
const modeSchema = z.enum(providerMode.enumValues);
const credentialInput = z.string().min(1).max(16_384);
const connectBody = z.object({
  provider: providerSchema,
  mode: modeSchema,
  credential: credentialInput,
  label: z.string().max(60).optional(),
  baseUrl: z.string().max(500).optional(),
});
const providerParams = z.object({ id: z.uuid() });

const accountResponse = {
  ...tenantRouteErrorResponses,
  200: providerResponse,
  404: errorResponseSchema,
};

export const providerEndpoints = {
  listProviders: endpoint(
    {
      operationId: 'listProviders',
      summary: 'List connected provider accounts',
      response: { 200: z.array(providerResponse), 401: errorResponseSchema },
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      return listProviders(request.server.db, request.tenantId);
    },
  ),
  connectProvider: endpoint(
    {
      operationId: 'connectProvider',
      summary: 'Connect a provider account',
      body: connectBody,
      response: { ...tenantRouteErrorResponses, 201: providerResponse },
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      try {
        return reply
          .code(201)
          .send(
            await connectProvider(
              request.server.db,
              request.server.credentials,
              request.server.tenancyMode,
              request.tenantId,
              request.body,
            ),
          );
      } catch (error) {
        if (error instanceof InvalidProviderError)
          return reply.code(400).send({ error: error.message });
        throw error;
      }
    },
  ),
  reconnectProvider: endpoint(
    {
      operationId: 'reconnectProvider',
      summary: 'Replace credentials for a connected account',
      params: providerParams,
      body: z.object({ credential: credentialInput }),
      response: accountResponse,
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      try {
        const account = await reconnectProvider(
          request.server.db,
          request.server.credentials,
          request.tenantId,
          request.params.id,
          request.body.credential,
        );
        return account ?? reply.code(404).send(httpError.notFound);
      } catch (error) {
        if (error instanceof InvalidProviderError)
          return reply.code(400).send({ error: error.message });
        throw error;
      }
    },
  ),
  updateProvider: endpoint(
    {
      operationId: 'updateProvider',
      summary: 'Edit a provider account label',
      params: providerParams,
      body: z.object({ label: z.string().min(1).max(60) }),
      response: accountResponse,
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      try {
        const account = await renameProvider(
          request.server.db,
          request.tenantId,
          request.params.id,
          request.body.label,
        );
        return account ?? reply.code(404).send(httpError.notFound);
      } catch (error) {
        if (error instanceof InvalidProviderError)
          return reply.code(400).send({ error: error.message });
        throw error;
      }
    },
  ),
  activateProvider: endpoint(
    {
      operationId: 'activateProvider',
      summary: 'Activate a provider account',
      params: providerParams,
      response: { 200: providerResponse, 401: errorResponseSchema, 404: errorResponseSchema },
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      const account = await activateProvider(
        request.server.db,
        request.tenantId,
        request.params.id,
      );
      return account ?? reply.code(404).send(httpError.notFound);
    },
  ),
  revokeProvider: endpoint(
    {
      operationId: 'revokeProvider',
      summary: 'Revoke a provider account and delete its credential',
      params: providerParams,
      response: { 204: z.null(), 401: errorResponseSchema, 404: errorResponseSchema },
    },
    async (request, reply) => {
      if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
      if (!(await revokeProvider(request.server.db, request.tenantId, request.params.id))) {
        return reply.code(404).send(httpError.notFound);
      }
      return reply.code(204).send(null);
    },
  ),
};
