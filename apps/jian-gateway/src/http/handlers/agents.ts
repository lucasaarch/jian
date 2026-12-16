/** HTTP contract for agent profiles, shared by the active and archived routes. */
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import {
  type Agents,
  createAgent,
  findAgent,
  listAgents,
  removeAgent,
  updateAgent,
} from '#gateway/features/agents/management.js';
import {
  AgentNotFoundError,
  InvalidAgentError,
  type NewAgent,
} from '#gateway/features/agents/profile.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

type AgentHttpOperations = Pick<Agents, 'create' | 'list' | 'find' | 'update' | 'remove'>;

const createAgentBody = z.object({
  name: z.string().max(80),
  instructions: z.string().max(20_000).nullable().optional(),
  avatar: z.string().max(100_000).nullable().optional(),
});
const updateAgentBody = createAgentBody.partial();
const agentParams = z.object({ id: z.uuid() });
const agentResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  instructions: z.string(),
  avatar: z.string().nullable(),
  archived: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** Infer the handler's request and reply types from the endpoint schema. */
function endpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

function defineAgentEndpoints(legacyAgents?: AgentHttpOperations) {
  return {
    listAgents: endpoint(
      {
        operationId: 'listAgents',
        summary: 'List agents',
        response: { 200: z.array(agentResponse), 401: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return legacyAgents
          ? legacyAgents.list(request.tenantId)
          : listAgents(request.server.db, request.tenantId);
      },
    ),

    getAgent: endpoint(
      {
        operationId: 'getAgent',
        summary: 'Read an agent',
        params: agentParams,
        response: { 200: agentResponse, 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          return legacyAgents
            ? await legacyAgents.find(request.tenantId, request.params.id)
            : await findAgent(request.server.db, request.tenantId, request.params.id);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    updateAgent: endpoint(
      {
        operationId: 'updateAgent',
        summary: 'Update an agent',
        params: agentParams,
        body: updateAgentBody,
        response: { ...tenantRouteErrorResponses, 200: agentResponse, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        // Omitted fields keep their saved values. A null avatar clears the image and null
        // instructions save an empty string because the stored instructions column is required.
        const { name, instructions, avatar } = request.body;
        const changes: Partial<NewAgent> = {};
        if (name !== undefined) changes.name = name;
        if (instructions !== undefined) changes.instructions = instructions ?? '';
        if (avatar !== undefined) changes.avatar = avatar;

        try {
          const changeset = {
            tenantId: request.tenantId,
            id: request.params.id,
            changes,
          };
          return legacyAgents
            ? await legacyAgents.update(changeset)
            : await updateAgent(request.server.db, changeset);
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    deleteAgent: endpoint(
      {
        operationId: 'deleteAgent',
        summary: 'Delete an agent and its data',
        params: agentParams,
        response: { 204: z.null(), 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          const target = {
            tenantId: request.tenantId,
            id: request.params.id,
          };
          if (legacyAgents) await legacyAgents.remove(target);
          else await removeAgent(request.server.db, target);
          return reply.code(204).send(null);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    createAgent: endpoint(
      {
        operationId: 'createAgent',
        summary: 'Create an agent',
        body: createAgentBody,
        response: { ...tenantRouteErrorResponses, 201: agentResponse },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          const { name, instructions, avatar } = request.body;
          const input = {
            tenantId: request.tenantId,
            name,
            instructions: instructions ?? '',
            avatar: avatar ?? null,
          };
          const agent = legacyAgents
            ? await legacyAgents.create(input)
            : await createAgent(request.server.db, input);
          return reply.code(201).send(agent);
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    ),
  };
}

/** Current app handlers read the database attached to their Fastify server. */
export const agentEndpoints = defineAgentEndpoints();

/** Bind the archived agent operations when exporting the Desktop protocol. */
export function createAgentEndpoints(agents: AgentHttpOperations) {
  return defineAgentEndpoints(agents);
}
