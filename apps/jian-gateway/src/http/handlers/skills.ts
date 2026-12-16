/** Workspace and agent skill routes use the same state as the conversation skill tools. */
import { z } from 'zod';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import {
  listAgentSkills,
  manageSkill,
  setAgentSkill,
  skillName,
  skillResponse,
  workspaceSkillAction,
} from '#gateway/features/skills/skills.js';
import { workspaceGuidance } from '#gateway/features/workspace/files.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const agent = z.object({ agentId: z.uuid() });
const summary = z.object({ name: z.string(), description: z.string() });
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema, 400: errorResponseSchema };
const listSchema = {
  operationId: 'listAgentSkills',
  params: agent,
  querystring: z.object({ offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }),
  response: {
    ...errors,
    200: z.object({
      skills: z.array(summary.extend({ enabled: z.boolean(), available: z.boolean() })),
      builtins: z.array(summary),
      nextOffset: z.number().int().nullable(),
    }),
  },
};
const setSchema = {
  operationId: 'setAgentSkill',
  params: agent.extend({ name: skillName }),
  body: z.strictObject({ enabled: z.boolean() }),
  response: { ...errors, 200: z.object({ enabled: z.boolean() }) },
};
const manageSchema = {
  operationId: 'manageWorkspaceSkill',
  summary: 'Manage skills in the current workspace',
  body: workspaceSkillAction,
  response: { ...tenantRouteErrorResponses, 200: skillResponse },
};
const list: RouteHandler<typeof listSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    return await listAgentSkills(request.tenantId, request.params.agentId, request.query.offset);
  } catch (error) {
    if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
    throw error;
  }
};
const set: RouteHandler<typeof setSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    const status = await setAgentSkill(
      request.tenantId,
      request.params.agentId,
      request.params.name,
      request.body.enabled,
    );
    if (status === 'builtin')
      return reply.code(400).send({ error: 'Built-in skills cannot be changed.' });
    if (status === 'missing') return reply.code(404).send(httpError.notFound);
    return { enabled: request.body.enabled };
  } catch (error) {
    if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
    throw error;
  }
};
const manage: RouteHandler<typeof manageSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const result = await manageSkill({ tenantId: request.tenantId }, request.body);
  if (request.body.action !== 'list' || !('skills' in result) || !request.body.workspaceAgentId)
    return result;
  const guidance = await workspaceGuidance({
    tenantId: request.tenantId,
    agentId: request.body.workspaceAgentId,
    conversationId: '',
    signal: new AbortController().signal,
    sources: request.body.workspaceFolders
      ? { kind: 'folders', folders: request.body.workspaceFolders }
      : undefined,
  }).catch(() => ({ skills: [], skillsTruncated: false }));
  return {
    ...result,
    repositorySkills: guidance.skills.map(({ name, description }) => ({ name, description })),
    repositorySkillsTruncated: guidance.skillsTruncated,
  };
};
export const skillEndpoints = {
  list: { schema: listSchema, handler: list },
  set: { schema: setSchema, handler: set },
  manage: { schema: manageSchema, handler: manage },
};
