import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agentRoles, InvalidAgentError, type NewAgent } from '../../../core/agents/agent.js';
import type { CreateAgentCommand, CreateAgentUseCase } from '../../../core/agents/create-agent.js';
import type { DeleteAgentUseCase } from '../../../core/agents/delete-agent.js';
import { AgentNotFoundError, type ReadAgentsUseCase } from '../../../core/agents/read-agents.js';
import type { UpdateAgentUseCase } from '../../../core/agents/update-agent.js';
import type { HttpController } from '../http-controller.js';
import { httpError, tenantRouteErrorResponses } from '../schemas/common.js';

const createAgentBody = z.object({
  name: z.string().max(80),
  description: z.string().max(500).nullable().optional(),
  role: z.enum(agentRoles).nullable().optional(),
  instructions: z.string().max(20_000).nullable().optional(),
  avatar: z.string().max(100_000).nullable().optional(),
});
const updateAgentBody = createAgentBody.partial();
const agentParams = z.object({ id: z.uuid() });
const agentResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  role: z.enum(agentRoles).nullable(),
  instructions: z.string(),
  avatar: z.string().nullable(),
  archived: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export class AgentsController implements HttpController {
  constructor({
    createAgent,
    readAgents,
    updateAgent,
    deleteAgent,
  }: {
    createAgent: CreateAgentUseCase;
    readAgents: ReadAgentsUseCase;
    updateAgent: UpdateAgentUseCase;
    deleteAgent: DeleteAgentUseCase;
  }) {
    this.createAgent = createAgent;
    this.readAgents = readAgents;
    this.updateAgent = updateAgent;
    this.deleteAgent = deleteAgent;
  }

  private readonly createAgent: CreateAgentUseCase;
  private readonly readAgents: ReadAgentsUseCase;
  private readonly updateAgent: UpdateAgentUseCase;
  private readonly deleteAgent: DeleteAgentUseCase;

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();

    routes.get(
      '/v1/agents',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Agents'],
          operationId: 'listAgents',
          summary: 'List agents',
          response: { 200: z.array(agentResponse), 401: z.object({ error: z.string() }) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return this.readAgents.list(request.tenantId);
      },
    );

    routes.get(
      '/v1/agents/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Agents'],
          operationId: 'getAgent',
          summary: 'Read an agent',
          params: agentParams,
          response: {
            200: agentResponse,
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.readAgents.find(request.tenantId, request.params.id);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.patch(
      '/v1/agents/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Agents'],
          operationId: 'updateAgent',
          summary: 'Update an agent',
          params: agentParams,
          body: updateAgentBody,
          response: {
            ...tenantRouteErrorResponses,
            200: agentResponse,
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const changes: Partial<NewAgent> = {
            ...(request.body.name !== undefined ? { name: request.body.name } : {}),
            ...(request.body.description !== undefined
              ? { description: request.body.description ?? '' }
              : {}),
            ...(request.body.role !== undefined ? { role: request.body.role } : {}),
            ...(request.body.instructions !== undefined
              ? { instructions: request.body.instructions ?? '' }
              : {}),
            ...(request.body.avatar !== undefined ? { avatar: request.body.avatar } : {}),
          };
          return await this.updateAgent.execute({
            tenantId: request.tenantId,
            id: request.params.id,
            changes,
          });
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.delete(
      '/v1/agents/:id',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Agents'],
          operationId: 'deleteAgent',
          summary: 'Delete an agent and its data',
          params: agentParams,
          response: {
            204: z.null(),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await this.deleteAgent.execute({ tenantId: request.tenantId, id: request.params.id });
          return reply.code(204).send(null);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.post(
      '/v1/agents',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Agents'],
          operationId: 'createAgent',
          summary: 'Create an agent',
          body: createAgentBody,
          response: { ...tenantRouteErrorResponses, 201: agentResponse },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const command: CreateAgentCommand = {
            ...request.body,
            description: request.body.description ?? '',
            role: request.body.role ?? null,
            instructions: request.body.instructions ?? '',
            avatar: request.body.avatar ?? null,
            tenantId: request.tenantId,
          };
          return reply.code(201).send(await this.createAgent.execute(command));
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    );
  }
}
