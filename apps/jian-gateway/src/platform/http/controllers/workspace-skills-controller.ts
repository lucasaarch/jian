import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { availableBuiltinSkills } from '#gateway/core/skills/builtin-skills.js';
import {
  type WorkspaceSkills,
  workspaceSkillAction,
} from '#gateway/core/skills/workspace-skills.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';

const version = z.number().int().positive();
const availability = z.object({ name: z.string(), available: z.boolean() });
const summary = availability.extend({
  description: z.string(),
  version,
  updatedAt: z.iso.datetime(),
  source: z.enum(['imported', 'agent', 'owner']),
  authorAgentId: z.string().nullable(),
});
const builtin = availability.extend({ description: z.string(), source: z.literal('built-in') });
const skillResponse = z.union([
  z.object({ error: z.string() }),
  z.object({
    skills: z.array(summary),
    builtins: z.array(builtin),
    nextOffset: z.number().int().nullable(),
  }),
  summary.extend({ markdown: z.string() }),
  availability.extend({
    markdown: z.string(),
    version: version.optional(),
    source: z.literal('built-in').optional(),
  }),
  z.object({
    currentVersion: version,
    revisions: z.array(z.object({ version, available: z.boolean(), updatedAt: z.iso.datetime() })),
  }),
  z.object({ deleted: z.string() }),
  z.object({ valid: z.literal(true), name: z.string() }),
  summary,
]);

export class WorkspaceSkillsController implements HttpController {
  private readonly skills: WorkspaceSkills;

  constructor({ workspaceSkills }: { workspaceSkills: WorkspaceSkills }) {
    this.skills = workspaceSkills;
  }

  register(app: FastifyInstance) {
    app.withTypeProvider<ZodTypeProvider>().post(
      '/v1/workspace/skills',
      {
        bodyLimit: 70_000,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Skills'],
          'x-jian-desktop': 'gateway',
          operationId: 'manageWorkspaceSkill',
          summary: 'Manage skills in the current workspace',
          body: workspaceSkillAction,
          response: { ...tenantRouteErrorResponses, 200: skillResponse },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        // The page lists the built-in library, not the tools available in a specific run.
        const builtins = availableBuiltinSkills({
          instructions: true,
          memories: true,
          memoryPrograms: false,
          workspaceSkills: true,
          browser: true,
          coding: true,
          shell: false,
        });
        const result = await this.skills.forAgent(
          request.tenantId,
          null,
          builtins,
        )({
          toolName: 'workspace_skills',
          input: request.body,
        });
        return skillResponse.parse(result ?? { error: 'Unknown skill action.' });
      },
    );
  }
}
