import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AgentMemories } from '#gateway/core/memories/agent-memories.js';
import { MemoryError, type MemoryScope } from '#gateway/core/memories/memory.js';
import {
  memoryKey,
  memoryKind,
  memoryQueryText,
  memoryWrite,
} from '#gateway/core/memories/memory-input.js';
import { AgentNotFoundError } from '#gateway/features/agents.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const base = '/v1/agents/:agentId/memories';
const item = `${base}/:key`;
const relation = `${item}/links/:linkedKey`;
const agentParams = z.object({ agentId: z.uuid() });
const itemParams = agentParams.extend({ key: memoryKey });
const linkParams = itemParams.extend({ linkedKey: memoryKey });
const memory = z.object({
  key: memoryKey,
  content: z.string(),
  version: z.number().int(),
  sourceConversationId: z.uuid().nullable(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  links: z.array(memoryKey),
});
const list = z.object({ items: z.array(memory), nextOffset: z.number().int().nullable() });
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema, 409: errorResponseSchema };
const common = { tags: ['Memories'], security: [{ bearerAuth: [] }] };

async function withAgent<T>(
  tenantId: string | null,
  agentId: string,
  reply: FastifyReply,
  execute: (scope: MemoryScope) => Promise<T>,
) {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    return await execute({ tenantId, agentId });
  } catch (error) {
    if (error instanceof AgentNotFoundError) return reply.code(404).send({ error: error.message });
    if (error instanceof MemoryError) {
      const status = { invalid: 400, missing: 404, conflict: 409 }[error.kind];
      return reply.code(status).send({ error: error.message });
    }
    throw error;
  }
}

export class MemoriesController implements HttpController {
  private readonly memories: AgentMemories;

  constructor({ agentMemories }: { agentMemories: AgentMemories }) {
    this.memories = agentMemories;
  }

  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      base,
      {
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'listAgentMemories',
          summary: 'Search and list memories for an agent',
          params: agentParams,
          querystring: z.object({
            query: memoryQueryText.optional(),
            kind: memoryKind.optional(),
            limit: z.coerce.number().int().min(1).max(50).optional(),
            offset: z.coerce.number().int().min(0).optional(),
          }),
          response: { ...errors, 200: list },
        },
      },
      (request, reply) =>
        withAgent(request.tenantId, request.params.agentId, reply, (scope) =>
          this.memories.list(scope, { ...request.query, limit: request.query.limit ?? 24 }),
        ),
    );
    routes.get(
      item,
      {
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'getAgentMemory',
          summary: 'Read a memory by its exact key',
          params: itemParams,
          response: { ...errors, 200: memory },
        },
      },
      (request, reply) =>
        withAgent(request.tenantId, request.params.agentId, reply, (scope) =>
          this.memories.read(scope, request.params.key),
        ),
    );
    routes.put(
      item,
      {
        bodyLimit: 32_768,
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'saveAgentMemory',
          summary: 'Create or update a memory at the expected version',
          params: itemParams,
          body: memoryWrite,
          response: { ...errors, 200: memory },
        },
      },
      (request, reply) =>
        withAgent(request.tenantId, request.params.agentId, reply, (scope) =>
          this.memories.write(scope, request.params.key, request.body),
        ),
    );
    routes.delete(
      item,
      {
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: 'deleteAgentMemory',
          summary: 'Delete a memory at the expected version',
          params: itemParams,
          querystring: z.object({
            expectedVersion: z.coerce.number().int().min(1).max(2_147_483_647),
          }),
          response: { ...errors, 204: z.null() },
        },
      },
      (request, reply) =>
        withAgent(request.tenantId, request.params.agentId, reply, async (scope) => {
          await this.memories.forget(scope, request.params.key, request.query.expectedVersion);
          return reply.code(204).send(null);
        }),
    );
    for (const linked of [true, false]) {
      routes.route({
        method: linked ? 'PUT' : 'DELETE',
        url: relation,
        schema: {
          ...common,
          'x-jian-desktop': 'gateway',
          operationId: linked ? 'linkAgentMemories' : 'unlinkAgentMemories',
          summary: linked ? 'Link two memories for recall' : 'Remove a memory link',
          params: linkParams,
          response: { ...errors, 200: memory },
        },
        handler: (request, reply) =>
          withAgent(request.tenantId, request.params.agentId, reply, (scope) =>
            this.memories.link(scope, request.params.key, request.params.linkedKey, linked),
          ),
      });
    }
  }
}
