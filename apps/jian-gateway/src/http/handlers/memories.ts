/** Desktop memory management uses the same versioned operations as the agent's tools. */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import {
  deleteMemory,
  linkMemory,
  listMemories,
  MemoryError,
  type MemoryScope,
  memoryKey,
  memoryKind,
  memoryQuery,
  memoryWrite,
  readMemory,
  writeMemory,
} from '#gateway/features/memories/memories.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const agent = z.object({ agentId: z.uuid() });
const item = agent.extend({ key: memoryKey });
const link = item.extend({ linkedKey: memoryKey });
const memory = z.object({
  key: memoryKey,
  content: z.string(),
  version: z.number().int(),
  sourceConversationId: z.uuid().nullable(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  links: z.array(memoryKey),
});
const errors = {
  ...tenantRouteErrorResponses,
  400: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const listSchema = {
  operationId: 'listAgentMemories',
  summary: 'Search and list memories for an agent',
  params: agent,
  querystring: z.object({
    query: memoryQuery.optional(),
    kind: memoryKind.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  }),
  response: {
    ...errors,
    200: z.object({ items: z.array(memory), nextOffset: z.number().int().nullable() }),
  },
};
const itemResponse = { ...errors, 200: memory };
const readSchema = {
  operationId: 'getAgentMemory',
  summary: 'Read a memory by its exact key',
  params: item,
  response: itemResponse,
};
const saveSchema = {
  operationId: 'saveAgentMemory',
  summary: 'Create or update a memory at the expected version',
  params: item,
  body: memoryWrite,
  response: itemResponse,
};
const deleteSchema = {
  operationId: 'deleteAgentMemory',
  summary: 'Delete a memory at the expected version',
  params: item,
  querystring: z.object({ expectedVersion: z.coerce.number().int().min(1).max(2147483647) }),
  response: { ...errors, 204: z.null() },
};
const linkSchema = {
  operationId: 'linkAgentMemories',
  summary: 'Link two memories for recall',
  params: link,
  response: itemResponse,
};
const unlinkSchema = {
  ...linkSchema,
  operationId: 'unlinkAgentMemories',
  summary: 'Remove a memory link',
};

async function withAgent<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  agentId: string,
  run: (scope: MemoryScope) => Promise<T>,
) {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    return await run({ tenantId: request.tenantId, agentId });
  } catch (error) {
    if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
    if (error instanceof MemoryError)
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

const list: RouteHandler<typeof listSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, (scope) => listMemories(scope, request.query));
const read: RouteHandler<typeof readSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, (scope) =>
    readMemory(scope, request.params.key),
  );
const save: RouteHandler<typeof saveSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, (scope) =>
    writeMemory(scope, request.params.key, request.body),
  );
const remove: RouteHandler<typeof deleteSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, async (scope) => {
    await deleteMemory(scope, request.params.key, request.query.expectedVersion);
    return reply.code(204).send(null);
  });
const addLink: RouteHandler<typeof linkSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, (scope) =>
    linkMemory(scope, request.params.key, request.params.linkedKey, true),
  );
const removeLink: RouteHandler<typeof unlinkSchema> = (request, reply) =>
  withAgent(request, reply, request.params.agentId, (scope) =>
    linkMemory(scope, request.params.key, request.params.linkedKey, false),
  );

export const memoryEndpoints = {
  list: { schema: listSchema, handler: list },
  read: { schema: readSchema, handler: read },
  save: { schema: saveSchema, handler: save },
  delete: { schema: deleteSchema, handler: remove },
  link: { schema: linkSchema, handler: addLink },
  unlink: { schema: unlinkSchema, handler: removeLink },
};
