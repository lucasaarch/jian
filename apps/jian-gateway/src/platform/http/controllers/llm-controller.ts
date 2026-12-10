import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentNotFoundError } from '../../../core/agents/read-agents.js';
import type { CompleteAgentChat } from '../../../core/llm/complete-agent-chat.js';
import { ArchivedAgentError } from '../../../core/llm/complete-agent-chat.js';
import type { CompleteChat } from '../../../core/llm/complete-chat.js';
import { InvalidChatRequestError } from '../../../core/llm/complete-chat.js';
import { LlmConversationNotFoundError } from '../../../core/llm/conversation-ports.js';
import type { ListProviderModels } from '../../../core/llm/list-provider-models.js';
import { ProviderAccountSelectionError } from '../../../core/llm/ports.js';
import type { ReadLlmConversations } from '../../../core/llm/read-llm-conversations.js';
import type { ReadLlmUsage } from '../../../core/llm/read-llm-usage.js';
import type { StreamAgentTurn } from '../../../core/llm/stream-agent-turn.js';
import type { HttpController } from '../http-controller.js';
import { httpError } from '../schemas/common.js';

const providerKind = z.enum([
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'groq',
  'xai',
  'openai-compatible',
]);
const modelResponse = z.object({
  id: z.string(),
  displayName: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputModalities: z.array(z.string()).optional(),
  outputModalities: z.array(z.string()).optional(),
  reasoningEfforts: z.array(z.string()).optional(),
  family: z.string().optional(),
  lifecycle: z.string().optional(),
  tools: z.boolean().optional(),
  price: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
});
const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  description: z.string().max(4_000),
  inputSchema: z.record(z.string(), z.unknown()),
});
const toolResultPart = z.object({
  type: z.literal('tool-result'),
  toolCallId: z.string().max(200),
  toolName: z.string().max(64),
  output: z.unknown(),
  isError: z.boolean().optional(),
});
const chatPart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(200_000) }),
  z.object({
    type: z.literal('image'),
    data: z.string().max(20_000_000),
    mediaType: z.string().startsWith('image/'),
  }),
  z.object({
    type: z.literal('file'),
    data: z.string().max(20_000_000),
    mediaType: z.string().max(200),
    filename: z.string().max(255).optional(),
  }),
  z.object({
    type: z.literal('tool-call'),
    toolCallId: z.string().max(200),
    toolName: z.string().max(64),
    input: z.unknown(),
  }),
  toolResultPart,
]);
const chatBody = z.object({
  provider: providerKind,
  accountId: z.uuid().optional(),
  modelId: z.string().min(1).max(200),
  messages: z
    .array(
      z.object({
        role: z.enum(['system', 'user', 'assistant']),
        content: z.union([z.string().max(200_000), z.array(chatPart).max(100)]),
      }),
    )
    .min(1)
    .max(200),
  tools: z.array(toolSchema).max(64).optional(),
  maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
const agentChatBody = chatBody.extend({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.union([z.string().max(200_000), z.array(chatPart).max(100)]),
      }),
    )
    .min(1)
    .max(200),
});
const agentTurnBody = z.object({
  conversationId: z.uuid().optional(),
  provider: providerKind,
  accountId: z.uuid().optional(),
  modelId: z.string().min(1).max(200),
  messages: z
    .array(
      z.discriminatedUnion('role', [
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.union([z.string().max(200_000), z.array(chatPart).max(100)]),
        }),
        z.object({ role: z.literal('tool'), content: z.array(toolResultPart).min(1).max(100) }),
      ]),
    )
    .min(1)
    .max(50)
    .superRefine((messages, context) => {
      if (JSON.stringify(messages).length > 25_000_000) {
        context.addIssue({ code: 'custom', message: 'The conversation input is too large.' });
      }
    }),
  tools: z.array(toolSchema).max(64).optional(),
  maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
const completionResponse = z.object({
  provider: providerKind,
  modelId: z.string(),
  text: z.string(),
  finishReason: z.string(),
  toolCalls: z.array(
    z.object({ toolCallId: z.string(), toolName: z.string(), input: z.unknown() }),
  ),
  usage: z.object({
    inputTokens: z.number().nullable(),
    outputTokens: z.number().nullable(),
    totalTokens: z.number().nullable(),
    cachedInputTokens: z.number().nullable(),
    costUsd: z.number().nullable(),
  }),
});

export class LlmController implements HttpController {
  constructor({
    completeChat,
    completeAgentChat,
    streamAgentTurn,
    listProviderModels,
    readLlmConversations,
    readLlmUsage,
  }: {
    completeChat: CompleteChat;
    completeAgentChat: CompleteAgentChat;
    streamAgentTurn: StreamAgentTurn;
    listProviderModels: ListProviderModels;
    readLlmConversations: ReadLlmConversations;
    readLlmUsage: ReadLlmUsage;
  }) {
    this.completeChat = completeChat;
    this.completeAgentChat = completeAgentChat;
    this.streamAgentTurn = streamAgentTurn;
    this.listProviderModels = listProviderModels;
    this.readLlmConversations = readLlmConversations;
    this.readLlmUsage = readLlmUsage;
  }

  private readonly completeChat: CompleteChat;
  private readonly completeAgentChat: CompleteAgentChat;
  private readonly streamAgentTurn: StreamAgentTurn;
  private readonly listProviderModels: ListProviderModels;
  private readonly readLlmConversations: ReadLlmConversations;
  private readonly readLlmUsage: ReadLlmUsage;

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();

    routes.get(
      '/v1/llm/usage',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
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
          summary: 'List an agent’s saved LLM conversations',
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.array(
              z.object({ id: z.uuid(), title: z.string().nullable(), createdAt: z.iso.datetime() }),
            ),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.readLlmConversations.list(request.tenantId, request.params.id);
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
          summary: 'Read an agent’s saved LLM conversation',
          params: z.object({ id: z.uuid(), conversationId: z.uuid() }),
          response: {
            200: z.array(
              z.object({
                id: z.uuid(),
                role: z.enum(['system', 'user', 'assistant', 'tool']),
                content: z.unknown(),
                createdAt: z.iso.datetime(),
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

    routes.delete(
      '/v1/llm/agents/:id/conversations/:conversationId',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          summary: 'Delete an agent conversation and its saved turns',
          params: z.object({ id: z.uuid(), conversationId: z.uuid() }),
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
          throw error;
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/conversations/stream',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          summary: 'Stream an agent turn and save it to a conversation',
          params: z.object({ id: z.uuid() }),
          body: agentTurnBody,
          response: {
            200: z.string(),
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const abort = new AbortController();
        const stop = () => abort.abort();
        request.raw.once('aborted', stop);
        reply.raw.once('close', () => {
          if (!reply.raw.writableEnded) abort.abort();
        });
        let started: Awaited<ReturnType<StreamAgentTurn['start']>>;
        try {
          started = await this.streamAgentTurn.start({
            tenantId: request.tenantId,
            agentId: request.params.id,
            ...request.body,
            abortSignal: abort.signal,
          });
        } catch (error) {
          if (
            error instanceof AgentNotFoundError ||
            error instanceof LlmConversationNotFoundError
          ) {
            return reply.code(404).send(httpError.notFound);
          }
          if (error instanceof ArchivedAgentError || error instanceof InvalidChatRequestError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
        reply.hijack();
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        try {
          for await (const event of started.events) {
            if (abort.signal.aborted) break;
            if (event.type === 'reasoning-delta') continue;
            const accepted = reply.raw.write(
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            );
            if (!accepted) await Promise.race([once(reply.raw, 'drain'), once(reply.raw, 'close')]);
          }
        } catch {
          if (!abort.signal.aborted && !reply.raw.destroyed) {
            reply.raw.write(
              `event: error\ndata: {"error":"The connected provider could not complete the request."}\n\n`,
            );
          }
        } finally {
          request.raw.removeListener('aborted', stop);
          if (!reply.raw.destroyed) reply.raw.end();
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/chat/stream',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
          summary: 'Stream an agent response, tool calls, and usage',
          params: z.object({ id: z.uuid() }),
          body: agentChatBody,
          response: {
            200: z.string(),
            400: z.object({ error: z.string() }),
            401: z.object({ error: z.string() }),
            404: z.object({ error: z.string() }),
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const abort = new AbortController();
        const stop = () => abort.abort();
        request.raw.once('aborted', stop);
        reply.raw.once('close', () => {
          if (!reply.raw.writableEnded) abort.abort();
        });
        let events: AsyncIterable<import('../../../core/llm/ports.js').LlmEvent>;
        try {
          events = await this.completeAgentChat.stream({
            tenantId: request.tenantId,
            agentId: request.params.id,
            ...request.body,
            abortSignal: abort.signal,
          });
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          if (error instanceof ArchivedAgentError || error instanceof InvalidChatRequestError) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }
        reply.hijack();
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        try {
          for await (const event of events) {
            if (abort.signal.aborted) break;
            if (event.type === 'reasoning-delta') continue;
            const accepted = reply.raw.write(
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            );
            if (!accepted) await Promise.race([once(reply.raw, 'drain'), once(reply.raw, 'close')]);
          }
        } catch {
          if (!abort.signal.aborted && !reply.raw.destroyed) {
            reply.raw.write(
              `event: error\ndata: {"error":"The connected provider could not complete the request."}\n\n`,
            );
          }
        } finally {
          request.raw.removeListener('aborted', stop);
          if (!reply.raw.destroyed) reply.raw.end();
        }
      },
    );

    routes.post(
      '/v1/llm/agents/:id/chat',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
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
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['LLM'],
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
