/** HTTP endpoints for tenant defaults and per-agent overrides. */
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import {
  readAgentDefaults,
  readTenantDefaults,
  updateAgentDefaults,
  updateTenantDefaults,
} from '#gateway/features/defaults/selections.js';
import { defaultsSchema, fieldSchema, patchSchema } from '#gateway/features/defaults/settings.js';
import { InvalidDefaultError } from '#gateway/features/defaults/validation.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

const tenantDefaultsResponse = { 200: defaultsSchema, ...tenantRouteErrorResponses };
const agentDefaultsResponse = {
  200: z.object({ inherited: defaultsSchema, overrides: patchSchema, effective: defaultsSchema }),
  404: errorResponseSchema,
  ...tenantRouteErrorResponses,
};
const readTenantSchema = {
  operationId: 'getGatewayDefaults',
  summary: 'Read tenant defaults',
  response: tenantDefaultsResponse,
};
const updateTenantSchema = {
  ...readTenantSchema,
  operationId: 'updateGatewayDefaults',
  summary: 'Update tenant defaults',
  body: patchSchema,
};
const readAgentSchema = {
  operationId: 'getAgentDefaults',
  summary: 'Read defaults for an agent',
  response: agentDefaultsResponse,
  params: z.object({ agentId: z.uuid() }),
};
const updateAgentSchema = {
  ...readAgentSchema,
  operationId: 'saveAgentDefaults',
  summary: 'Update an agent’s default overrides',
  body: z.strictObject({
    values: patchSchema,
    inherit: z.array(fieldSchema).max(fieldSchema.options.length),
  }),
};

/** Infer each handler's request and reply types from its schema. */
function endpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

export const defaultsEndpoints = {
  getTenant: endpoint(readTenantSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    return readTenantDefaults(request.server.db, request.tenantId);
  }),
  patchTenant: endpoint(updateTenantSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

    try {
      return await updateTenantDefaults(request.server.db, request.tenantId, request.body);
    } catch (error) {
      if (error instanceof InvalidDefaultError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  }),
  getAgent: endpoint(readAgentSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const result = await readAgentDefaults(
      request.server.db,
      request.tenantId,
      request.params.agentId,
    );
    return result ?? reply.code(404).send(httpError.notFound);
  }),
  patchAgent: endpoint(updateAgentSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const { values, inherit } = request.body;

    try {
      const result = await updateAgentDefaults(
        request.server.db,
        request.tenantId,
        request.params.agentId,
        values,
        inherit,
      );
      return result ?? reply.code(404).send(httpError.notFound);
    } catch (error) {
      if (error instanceof InvalidDefaultError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  }),
};
