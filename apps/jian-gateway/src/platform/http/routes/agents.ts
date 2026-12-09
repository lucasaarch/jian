import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agentRoles, InvalidAgentError } from '../../../core/agents/agent.js';
import type { CreateAgentCommand, CreateAgentUseCase } from '../../../core/agents/create-agent.js';
import { httpError, tenantRouteErrorResponses } from '../schemas/common.js';

const createAgentBody = z.object({
  name: z.string().max(80),
  description: z.string().max(500).nullable().optional(),
  role: z.enum(agentRoles).nullable().optional(),
  instructions: z.string().max(20_000).nullable().optional(),
  avatar: z.string().max(100_000).nullable().optional(),
});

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

export function registerAgentRoutes(app: FastifyInstance, createAgent: CreateAgentUseCase): void {
  app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().post(
    '/v1/agents',
    {
      schema: {
        security: [{ bearerAuth: [] }],
        tags: ['Agents'],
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
        const agent = await createAgent.execute(command);
        return reply.code(201).send(agent);
      } catch (error) {
        if (error instanceof InvalidAgentError) {
          return reply.code(400).send({ error: error.message });
        }
        throw error;
      }
    },
  );
}
