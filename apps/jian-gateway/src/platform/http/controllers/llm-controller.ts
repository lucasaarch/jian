import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { chatSources } from '#gateway/core/llm/chat-sources.js';
import type { CompleteAgentChat } from '#gateway/core/llm/complete-agent-chat.js';
import { ArchivedAgentError } from '#gateway/core/llm/complete-agent-chat.js';
import type { CompleteChat } from '#gateway/core/llm/complete-chat.js';
import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import {
  LlmConversationArchivedError,
  LlmConversationBusyError,
  LlmConversationNotFoundError,
  LlmRunResumeConflictError,
  MAX_CONVERSATION_TITLE_LENGTH,
} from '#gateway/core/llm/conversation-ports.js';
import {
  ConversationTitleGenerationError,
  ConversationTitleUnavailableError,
  type GenerateConversationTitle,
} from '#gateway/core/llm/generate-conversation-title.js';
import type { ListProviderModels } from '#gateway/core/llm/list-provider-models.js';
import { ProviderAccountSelectionError } from '#gateway/core/llm/ports.js';
import type { ReadLlmConversations } from '#gateway/core/llm/read-llm-conversations.js';
import type { ReadLlmUsage } from '#gateway/core/llm/read-llm-usage.js';
import type { StreamAgentTurn } from '#gateway/core/llm/stream-agent-turn.js';
import { AgentNotFoundError } from '#gateway/features/agents.js';
import { BrowserRequests } from '#gateway/platform/http/browser-requests.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { limitLlmRequests } from '#gateway/platform/http/llm-admission.js';
import { sendLlmStream } from '#gateway/platform/http/llm-stream.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';
import {
  agentChatBody,
  agentTurnBody,
  chatBody,
  completionResponse,
  modelResponse,
  providerKind,
} from '#gateway/platform/http/schemas/llm.js';

const CHAT_BODY_LIMIT = 30_000_000;
const conversationParams = z.object({ id: z.uuid(), conversationId: z.uuid() });
const conversationTitle = z.string().trim().min(1).max(MAX_CONVERSATION_TITLE_LENGTH);
const conversationErrors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

export class LlmController implements HttpController {
  constructor({
    completeChat,
    completeAgentChat,
    streamAgentTurn,
    generateConversationTitle,
    listProviderModels,
    readLlmConversations,
    readLlmUsage,
  }: {
    completeChat: CompleteChat;
    completeAgentChat: CompleteAgentChat;
    streamAgentTurn: StreamAgentTurn;
    generateConversationTitle: GenerateConversationTitle;
    listProviderModels: ListProviderModels;
    readLlmConversations: ReadLlmConversations;
    readLlmUsage: ReadLlmUsage;
  }) {
    this.completeChat = completeChat;
    this.completeAgentChat = completeAgentChat;
    this.streamAgentTurn = streamAgentTurn;
    this.generateConversationTitle = generateConversationTitle;
    this.listProviderModels = listProviderModels;
    this.readLlmConversations = readLlmConversations;
    this.readLlmUsage = readLlmUsage;
  }

  private readonly completeChat: CompleteChat;
  private readonly completeAgentChat: CompleteAgentChat;
  private readonly streamAgentTurn: StreamAgentTurn;
  private readonly generateConversationTitle: GenerateConversationTitle;
  private readonly listProviderModels: ListProviderModels;
  private readonly readLlmConversations: ReadLlmConversations;
  private readonly readLlmUsage: ReadLlmUsage;

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();

    limitLlmRequests(app);
    const shutdown = new AbortController();
    app.addHook('preClose', async () => shutdown.abort());

    routes.get(
      '/v1/llm/usage',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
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
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.readLlmUsage.execute(
            request.tenantId,
            request.query.days,
            request.query.agentId,
          );
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.get(
      '/v1/llm/models',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'listLlmModels',
          summary: 'List models available to the active provider account',
          querystring: z.object({ provider: providerKind, accountId: z.uuid().optional() }),
          response: {
            200: z.array(modelResponse),
            401: z.object({ error: z.string() }),
            409: z.object({ error: z.string() }),
            502: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.listProviderModels.execute(
            request.tenantId,
            request.query.provider,
            request.query.accountId,
          );
        } catch (error) {
          if (error instanceof ProviderAccountSelectionError) {
            return reply.code(409).send({ error: error.message });
          }
          return reply
            .code(502)
            .send({ error: 'Could not retrieve models from the connected provider.' });
        }
      },
    );

    routes.get(
      '/v1/llm/agents/:id/conversations',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'listConversations',
          summary: 'List an agent’s saved LLM conversations',
          params: z.object({ id: z.uuid() }),
          querystring: z.object({ includeArchived: z.enum(['true', 'false']).optional() }),
          response: {
            200: z.array(
              z.object({
                id: z.uuid(),
                title: z.string().nullable(),
                createdAt: z.iso.datetime(),
                archived: z.boolean(),
                sources: chatSources.optional(),
                lastCompletedAt: z.iso.datetime().optional(),
                channel: z.enum(['whatsapp', 'telegram']).optional(),
                status: z.enum(['idle', 'running', 'done', 'pending']),
              }),
            ),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.readLlmConversations.list(
            request.tenantId,
            request.params.id,
            request.query.includeArchived === 'true',
          );
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    );

    routes.get(
      '/v1/llm/agents/:id/conversations/:conversationId',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'getConversation',
          summary: 'Read an agent’s saved LLM conversation',
          params: conversationParams,
          querystring: z.object({ before: z.uuid().optional() }),
          response: {
            200: z.array(
              z.object({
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
              }),
            ),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.readLlmConversations.read(
            request.tenantId,
            request.params.id,
            request.params.conversationId,
            request.query.before,
          );
        } catch (error) {
          if (
            error instanceof AgentNotFoundError ||
            error instanceof LlmConversationNotFoundError
          ) {
            return reply.code(404).send(httpError.notFound);
          }
          throw error;
        }
      },
    );

    routes.patch(
      '/v1/llm/agents/:id/conversations/:conversationId',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'updateConversation',
          summary: 'Rename, archive, or restore an agent conversation',
          params: conversationParams,
          body: z
            .strictObject({
              title: conversationTitle.optional(),
              archived: z.boolean().optional(),
            })
            .refine(
              ({ title, archived }) => title !== undefined || archived !== undefined,
              'Provide a title or archive state.',
            ),
          response: { 204: z.null(), ...conversationErrors },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await this.readLlmConversations.update(
            request.tenantId,
            request.params.id,
            request.params.conversationId,
            request.body,
          );
          return reply.code(204).send(null);
        } catch (error) {
          if (error instanceof AgentNotFoundError || error instanceof LlmConversationNotFoundError)
            return reply.code(404).send(httpError.notFound);
          if (error instanceof LlmConversationBusyError)
            return reply.code(409).send({ error: error.message });
          throw error;
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/conversations/:conversationId/title',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'suggestConversationTitle',
          summary: 'Suggest a title from the first user message without saving it',
          params: conversationParams,
          response: {
            200: z.object({ title: conversationTitle }),
            ...conversationErrors,
            502: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const { tenantId } = request;
        if (!tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const title = await this.generateConversationTitle.suggest({
            tenantId,
            agentId: request.params.id,
            conversationId: request.params.conversationId,
          });
          return { title };
        } catch (error) {
          if (error instanceof LlmConversationNotFoundError)
            return reply.code(404).send(httpError.notFound);
          if (error instanceof ConversationTitleUnavailableError)
            return reply.code(409).send({ error: error.message });
          if (error instanceof ConversationTitleGenerationError)
            return reply.code(502).send({ error: error.message });
          throw error;
        }
      },
    );

    routes.delete(
      '/v1/llm/agents/:id/conversations/:conversationId',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'deleteConversation',
          summary: 'Delete an agent conversation and its saved turns',
          params: conversationParams,
          response: {
            204: z.null(),
            ...conversationErrors,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await this.readLlmConversations.delete(
            request.tenantId,
            request.params.id,
            request.params.conversationId,
          );
          return reply.code(204).send(null);
        } catch (error) {
          if (
            error instanceof AgentNotFoundError ||
            error instanceof LlmConversationNotFoundError
          ) {
            return reply.code(404).send(httpError.notFound);
          }
          if (error instanceof LlmConversationBusyError)
            return reply.code(409).send({ error: error.message });
          throw error;
        }
      },
    );

    const browserRequests = new BrowserRequests();
    routes.post(
      '/v1/agents/:id/conversations/:conversationId/browser-results',
      {
        bodyLimit: 128_000,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'answerBrowserRequest',
          summary: 'Answer a pending Inspector browser request on an active chat stream',
          params: conversationParams,
          body: z.object({
            requestId: z.uuid(),
            reply: z.union([
              z.strictObject({ result: z.string().max(20000) }),
              z.strictObject({ error: z.string().max(1000) }),
            ]),
          }),
          response: {
            200: z.object({ accepted: z.boolean() }),
            ...tenantRouteErrorResponses,
            404: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { id, conversationId } = request.params;
        if (
          !browserRequests.answer(
            request.tenantId,
            id,
            conversationId,
            request.body.requestId,
            request.body.reply,
          )
        )
          return reply.code(404).send(httpError.notFound);
        return { accepted: true };
      },
    );

    routes.post(
      '/v1/llm/agents/:id/conversations/stream',
      {
        bodyLimit: CHAT_BODY_LIMIT,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'streamConversation',
          summary: 'Stream an agent turn and save it to a conversation',
          params: z.object({ id: z.uuid() }),
          body: agentTurnBody,
          response: {
            200: z.string(),
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            409: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        const { tenantId } = request;
        if (!tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await sendLlmStream(
            request,
            reply,
            async (abortSignal, sendBrowser) => {
              const { inspectorBrowser, ...body } = request.body;
              const turn = await this.streamAgentTurn.start({
                tenantId,
                agentId: request.params.id,
                ...body,
                browser: inspectorBrowser
                  ? browserRequests.forStream(tenantId, request.params.id, abortSignal, sendBrowser)
                  : undefined,
                abortSignal,
              });
              return turn.events;
            },
            shutdown.signal,
          );
        } catch (error) {
          if (reply.sent) return;
          if (
            error instanceof AgentNotFoundError ||
            error instanceof LlmConversationNotFoundError
          ) {
            return reply.code(404).send(httpError.notFound);
          }
          if (
            error instanceof LlmConversationBusyError ||
            error instanceof LlmConversationArchivedError ||
            error instanceof LlmRunResumeConflictError
          ) {
            return reply.code(409).send({ error: error.message });
          }
          if (error instanceof ArchivedAgentError || error instanceof InvalidChatRequestError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/chat/stream',
      {
        bodyLimit: CHAT_BODY_LIMIT,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'streamAgentChat',
          summary: 'Stream an agent response, tool calls, and usage',
          params: z.object({ id: z.uuid() }),
          body: agentChatBody,
          response: {
            200: z.string(),
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            409: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        const { tenantId } = request;
        if (!tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await sendLlmStream(
            request,
            reply,
            async (abortSignal) => {
              return this.completeAgentChat.stream({
                tenantId,
                agentId: request.params.id,
                ...request.body,
                abortSignal,
              });
            },
            shutdown.signal,
          );
        } catch (error) {
          if (reply.sent) return;
          if (
            error instanceof AgentNotFoundError ||
            error instanceof LlmConversationNotFoundError
          ) {
            return reply.code(404).send(httpError.notFound);
          }
          if (error instanceof LlmConversationBusyError) {
            return reply.code(409).send({ error: error.message });
          }
          if (error instanceof ArchivedAgentError || error instanceof InvalidChatRequestError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/chat',
      {
        bodyLimit: CHAT_BODY_LIMIT,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'completeAgentChat',
          summary: 'Run an agent with its saved role and instructions',
          params: z.object({ id: z.uuid() }),
          body: agentChatBody,
          response: {
            200: completionResponse,
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
            409: z.object({ error: z.string() }),
            502: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.completeAgentChat.execute({
            tenantId: request.tenantId,
            agentId: request.params.id,
            ...request.body,
          });
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          if (error instanceof ArchivedAgentError)
            return reply.code(400).send({ error: error.message });
          if (error instanceof InvalidChatRequestError)
            return reply.code(400).send({ error: error.message });
          if (error instanceof ProviderAccountSelectionError)
            return reply.code(409).send({ error: error.message });
          return reply
            .code(502)
            .send({ error: 'The connected provider could not complete the request.' });
        }
      },
    );

    routes.post(
      '/v1/llm/chat',
      {
        bodyLimit: CHAT_BODY_LIMIT,
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          'x-jian-desktop': 'gateway',
          operationId: 'completeChat',
          summary: 'Send a chat request through the active provider account',
          body: chatBody,
          response: {
            200: completionResponse,
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            409: z.object({ error: z.string() }),
            502: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.completeChat.execute({ tenantId: request.tenantId, ...request.body });
        } catch (error) {
          if (error instanceof InvalidChatRequestError) {
            return reply.code(400).send({ error: error.message });
          }
          if (error instanceof ProviderAccountSelectionError) {
            return reply.code(409).send({ error: error.message });
          }
          return reply
            .code(502)
            .send({ error: 'The connected provider could not complete the request.' });
        }
      },
    );
  }
}
