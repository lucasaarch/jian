import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentSkills } from '#gateway/core/skills/agent-skills.js';
import { skillName } from '#gateway/core/skills/workspace-skills.js';
import { AgentNotFoundError } from '#gateway/features/agents.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const agentParams = z.object({ agentId: z.uuid() });
const base = '/v1/agents/:agentId/skills';
const common = { tags: ['Skills'], security: [{ bearerAuth: [] }] };
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema };

export class AgentSkillsController implements HttpController {
  private readonly skills: AgentSkills;

  constructor({ agentSkills }: { agentSkills: AgentSkills }) {
    this.skills = agentSkills;
  }

  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<ZodTypeProvider>();
    const summary = z.object({ name: z.string(), description: z.string() });
    routes.get(
      base,
      {
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'listAgentSkills',
          params: agentParams,
          querystring: z.object({
            offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
          }),
          response: {
            ...errors,
            200: z.object({
              skills: z.array(summary.extend({ enabled: z.boolean(), available: z.boolean() })),
              builtins: z.array(summary),
              nextOffset: z.number().int().nullable(),
            }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.skills.list(
            request.tenantId,
            request.params.agentId,
            request.query.offset,
            30,
          );
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );
    routes.put(
      `${base}/:name`,
      {
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'setAgentSkill',
          params: agentParams.extend({ name: skillName }),
          body: z.strictObject({ enabled: z.boolean() }),
          response: {
            ...errors,
            400: errorResponseSchema,
            200: z.object({ enabled: z.boolean() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const { agentId, name } = request.params;
          const { enabled } = request.body;
          const result = await this.skills.setEnabled(request.tenantId, agentId, name, enabled);
          if (result === 'builtin')
            return reply.code(400).send({ error: 'Built-in skills cannot be changed.' });
          if (result === 'missing') return reply.code(404).send(httpError.notFound);
          return { enabled };
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );
  }
}
