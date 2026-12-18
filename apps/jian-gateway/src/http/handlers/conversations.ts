/** HTTP route schemas and adapters for saved conversation history. */
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import {
  ConversationDiffUnavailableError,
  readConversationDiff,
} from '#gateway/features/conversations/diff.js';
import {
  ConversationBusyError,
  ConversationNotFoundError,
  deleteConversation,
  InvalidConversationError,
  listConversations,
  readConversation,
  readConversationUsage,
  suggestConversationTitle,
  updateConversation,
} from '#gateway/features/conversations/history.js';
import { conversationSources } from '#gateway/features/conversations/protocol.js';
import {
  ConversationTitleGenerationError,
  ConversationTitleUnavailableError,
  MAX_CONVERSATION_TITLE_LENGTH,
} from '#gateway/features/conversations/titles.js';
import { WorkspaceError } from '#gateway/features/workspace/files.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

const conversationParams = z.object({ id: z.uuid(), conversationId: z.uuid() });
const conversationTitle = z.string().trim().min(1).max(MAX_CONVERSATION_TITLE_LENGTH);
const conversationErrors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const summaryResponse = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  archived: z.boolean(),
  channel: z.enum(['whatsapp', 'telegram']).optional(),
  sources: conversationSources.optional(),
  lastCompletedAt: z.iso.datetime().optional(),
  status: z.enum(['idle', 'running', 'done', 'pending']),
  activeTool: z.object({ name: z.string(), target: z.string().optional() }).optional(),
  contextUsage: z
    .object({
      provider: z.string(),
      accountId: z.uuid(),
      modelId: z.string(),
      used: z.number().int().nonnegative(),
      breakdown: z
        .object({
          conversation: z.number().int().nonnegative(),
          tools: z.number().int().nonnegative(),
          skills: z.number().int().nonnegative(),
          memories: z.number().int().nonnegative().default(0),
          instructions: z.number().int().nonnegative(),
          other: z.number().int().nonnegative(),
        })
        .optional(),
    })
    .optional(),
});
const messageResponse = z.object({
  id: z.uuid(),
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.unknown(),
  createdAt: z.iso.datetime(),
  receivedAudio: z.object({ id: z.uuid(), mediaType: z.string() }).optional(),
  liveDelegated: z.boolean().optional(),
  inProgress: z.boolean().optional(),
  liveCall: z
    .object({
      durationMs: z.number().int().nonnegative(),
      summary: z.string().nullable().optional(),
    })
    .optional(),
});
const listSchema = {
  operationId: 'listConversations',
  summary: 'List an agent’s saved LLM conversations',
  params: z.object({ id: z.uuid() }),
  querystring: z.object({ includeArchived: z.enum(['true', 'false']).optional() }),
  response: {
    200: z.array(summaryResponse),
    ...tenantRouteErrorResponses,
    404: errorResponseSchema,
  },
};
const readSchema = {
  operationId: 'getConversation',
  summary: 'Read an agent’s saved LLM conversation',
  params: conversationParams,
  querystring: z.object({ before: z.uuid().optional() }),
  response: {
    200: z.array(messageResponse),
    ...tenantRouteErrorResponses,
    404: errorResponseSchema,
  },
};
const conversationDiffParams = z.object({ agentId: z.uuid(), conversationId: z.uuid() });
const diffResponse = z.object({
  diffs: z.array(
    z.object({
      rootIndex: z.number().int().positive(),
      diff: z.string(),
      exitCode: z.number().int().nullable(),
      error: z.string().optional(),
    }),
  ),
});
const diffSchema = {
  operationId: 'readConversationDiff',
  summary: 'Read pending Git changes in a conversation’s selected folders',
  params: conversationDiffParams,
  response: {
    200: diffResponse,
    ...conversationErrors,
    400: errorResponseSchema,
  },
};
const updateSchema = {
  operationId: 'updateConversation',
  summary: 'Rename, archive, or restore an agent conversation',
  params: conversationParams,
  body: z
    .strictObject({ title: conversationTitle.optional(), archived: z.boolean().optional() })
    .refine(({ title, archived }) => title !== undefined || archived !== undefined),
  response: { 204: z.null(), ...conversationErrors },
};
const suggestSchema = {
  operationId: 'suggestConversationTitle',
  summary: 'Suggest a title from the first user message without saving it',
  params: conversationParams,
  response: {
    200: z.object({ title: conversationTitle }),
    ...conversationErrors,
    502: errorResponseSchema,
  },
};
const deleteSchema = {
  operationId: 'deleteConversation',
  summary: 'Delete an agent conversation and its saved turns',
  params: conversationParams,
  response: { 204: z.null(), ...conversationErrors },
};
const usageSchema = {
  operationId: 'getLlmUsage',
  summary: 'Read model usage and estimated list price',
  querystring: z.object({
    days: z.coerce.number().int().min(1).max(365).default(30),
    agentId: z.uuid().optional(),
  }),
  response: {
    200: z.array(
      z.object({
        provider: z.string(),
        modelId: z.string(),
        calls: z.number().int(),
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
        cachedInputTokens: z.number().int(),
        estimatedCostUsd: z.number().nullable(),
        unpricedCalls: z.number().int(),
      }),
    ),
    ...tenantRouteErrorResponses,
    404: errorResponseSchema,
  },
};

/** Infer the handler's request and reply types from its route schema. */
function conversationEndpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

/** HTTP adapters consumed by the route registry. Keep response schemas aligned with Desktop. */
export const conversationEndpoints = {
  listConversations: conversationEndpoint(listSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      return await listConversations(
        request.server.db,
        request.tenantId,
        request.params.id,
        request.query.includeArchived === 'true',
      );
    } catch (error) {
      if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
      throw error;
    }
  }),

  getConversation: conversationEndpoint(readSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      const messages = await readConversation(
        request.server.db,
        request.tenantId,
        request.params.id,
        request.params.conversationId,
        request.query.before,
      );
      return messages ?? reply.code(404).send(httpError.notFound);
    } catch (error) {
      if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
      throw error;
    }
  }),

  readDiff: conversationEndpoint(diffSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      const result = await readConversationDiff(request.server.db, {
        tenantId: request.tenantId,
        agentId: request.params.agentId,
        conversationId: request.params.conversationId,
      });
      return result ?? reply.code(404).send(httpError.notFound);
    } catch (error) {
      if (error instanceof ConversationDiffUnavailableError || error instanceof WorkspaceError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  }),

  updateConversation: conversationEndpoint(updateSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const { id: agentId, conversationId } = request.params;
    try {
      await updateConversation(request.server.db, {
        tenantId: request.tenantId,
        agentId,
        conversationId,
        changes: request.body,
      });
      return reply.code(204).send(null);
    } catch (error) {
      if (error instanceof AgentNotFoundError || error instanceof ConversationNotFoundError)
        return reply.code(404).send(httpError.notFound);
      if (error instanceof ConversationBusyError)
        return reply.code(409).send({ error: error.message });
      if (error instanceof InvalidConversationError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  }),

  suggestConversationTitle: conversationEndpoint(suggestSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      const title = await suggestConversationTitle(
        request.tenantId,
        request.params.id,
        request.params.conversationId,
      );
      return { title };
    } catch (error) {
      if (error instanceof AgentNotFoundError || error instanceof ConversationNotFoundError)
        return reply.code(404).send(httpError.notFound);
      if (error instanceof ConversationTitleUnavailableError)
        return reply.code(409).send({ error: error.message });
      if (error instanceof ConversationTitleGenerationError)
        return reply.code(502).send({ error: error.message });
      throw error;
    }
  }),

  deleteConversation: conversationEndpoint(deleteSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      await deleteConversation(request.server.db, {
        tenantId: request.tenantId,
        agentId: request.params.id,
        conversationId: request.params.conversationId,
      });
      return reply.code(204).send(null);
    } catch (error) {
      if (error instanceof AgentNotFoundError || error instanceof ConversationNotFoundError)
        return reply.code(404).send(httpError.notFound);
      if (error instanceof ConversationBusyError)
        return reply.code(409).send({ error: error.message });
      throw error;
    }
  }),

  getLlmUsage: conversationEndpoint(usageSchema, async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      return await readConversationUsage(
        request.server.db,
        request.tenantId,
        request.query.days,
        request.query.agentId,
      );
    } catch (error) {
      if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
      if (error instanceof InvalidConversationError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  }),
};
