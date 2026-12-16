/**
 * HTTP adapters for saved and stateless model turns. Wire schemas live in
 * `turn-protocol.ts`; this module binds them to route handlers and stream transport.
 * Saved turns are admitted by `requestId`, then replayed from the journal sequence in
 * `Last-Event-ID`; clients may reconnect by posting the same body again. Execution lives
 * in `turns.ts`, with durable lifecycle coordination in `turn-state.ts`.
 */
import { once } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ConversationControl,
  ConversationControlAction,
  TurnChatBody,
  TurnCompletion,
  TurnStartBody,
  TurnStreamEvent,
} from '#gateway/features/conversations/turn-protocol.js';
import {
  completionResponseSchema,
  conversationControlActionSchema,
  conversationControlSchema,
  turnAgentChatBodySchema,
  turnChatBodySchema,
  turnEventSchema,
  turnStartBodySchema,
} from '#gateway/features/conversations/turn-protocol.js';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';

type TurnScope = { tenantId: string; agentId: string };
type ConversationScope = TurnScope & { conversationId: string };
type TurnSequenceEvent = { sequence: number; event: TurnStreamEvent };
type SupportedControlAction = Extract<
  ConversationControlAction,
  { action: 'protection' | 'steer' }
>;

/** The HTTP adapter needs only this feature's public operations. */
export interface TurnHttpOperations {
  start(input: TurnStartBody & TurnScope): Promise<{ runId: string; conversationId: string }>;
  follow(input: {
    tenantId: string;
    agentId: string;
    runId: string;
    after?: number;
    signal: AbortSignal;
  }): AsyncGenerator<TurnSequenceEvent>;
  assertReadable(input: { tenantId: string; agentId: string; runId: string }): Promise<void>;
  cancel(input: TurnScope & { requestId: string }): Promise<void>;
  readControl(input: ConversationScope): Promise<ConversationControl>;
  updateControl(
    input: ConversationScope,
    action: SupportedControlAction,
  ): Promise<ConversationControl>;
  complete(
    input: TurnChatBody & { tenantId: string; agentId?: string; signal: AbortSignal },
  ): Promise<TurnCompletion>;
  streamChat(
    input: TurnChatBody & { tenantId: string; agentId?: string; signal: AbortSignal },
  ): AsyncIterable<TurnStreamEvent>;
}

const agentParams = z.object({ id: z.uuid() });
const conversationParams = z.object({ agentId: z.uuid(), conversationId: z.uuid() });
const cancelParams = z.object({ id: z.uuid(), requestId: z.uuid() });
const turnErrors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  429: errorResponseSchema,
  502: errorResponseSchema,
  503: errorResponseSchema,
};
const eventStreamResponse = z
  .string()
  .meta({ content: { 'text/event-stream': { schema: { type: 'string' } } } });
const savedStreamSchema = {
  operationId: 'streamConversation',
  summary: 'Stream a saved agent turn and resume it from its event cursor',
  params: agentParams,
  headers: z.object({
    'last-event-id': z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .optional(),
  }),
  body: turnStartBodySchema,
  response: { 200: eventStreamResponse, ...turnErrors },
};
const statelessAgentStreamSchema = {
  operationId: 'streamAgentChat',
  summary: 'Stream an agent response, tool calls, and usage',
  params: agentParams,
  body: turnAgentChatBodySchema,
  response: { 200: eventStreamResponse, ...turnErrors },
};
const followTurnSchema = {
  operationId: 'followConversationTurn',
  summary: 'Replay a saved turn from its event cursor',
  params: z.object({ id: z.uuid(), runId: z.uuid() }),
  headers: z.object({
    'last-event-id': z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .optional(),
  }),
  response: { 200: eventStreamResponse, ...turnErrors },
};
const cancelTurnSchema = {
  operationId: 'cancelConversationTurn',
  summary: 'Cancel a saved turn by its request ID',
  params: cancelParams,
  response: { 204: z.null(), ...turnErrors },
};
const readControlSchema = {
  operationId: 'readConversationControl',
  summary: 'Read the current turn status and conversation controls',
  params: conversationParams,
  response: { 200: conversationControlSchema, ...turnErrors },
};
const updateControlSchema = {
  operationId: 'updateConversationControl',
  summary: 'Update protection or steer an active conversation turn',
  params: conversationParams,
  body: conversationControlActionSchema,
  response: { 200: conversationControlSchema, ...turnErrors },
};
const completeAgentChatSchema = {
  operationId: 'completeAgentChat',
  summary: 'Complete a chat using an agent',
  params: agentParams,
  body: turnAgentChatBodySchema,
  response: { 200: completionResponseSchema, ...turnErrors },
};
const completeChatSchema = {
  operationId: 'completeChat',
  summary: 'Complete a chat using the active provider account',
  body: turnChatBodySchema,
  response: { 200: completionResponseSchema, ...turnErrors },
};

const unsupportedToolsMessage = 'Tools are not available for this turn yet.';
const unsupportedControlMessage = 'This conversation control action is not available yet.';
const streamTimeoutMs = 10 * 60_000;
const heartbeatMs = 15_000;

function hasRequestedTools(body: { tools?: unknown[]; runtimeTools?: unknown[] }) {
  return Boolean(body.tools?.length || body.runtimeTools?.length);
}

function sequenceFromHeader(header: string | string[] | undefined): number | undefined {
  if (header === undefined) return undefined;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value || !/^\d+$/.test(value)) return undefined;
  const sequence = Number(value);
  return Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : undefined;
}

function writeEvent(reply: FastifyReply, event: TurnStreamEvent, sequence?: number) {
  const id = sequence === undefined ? '' : `id: ${sequence}\n`;
  return reply.raw.write(`${id}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

async function writeWithBackpressure(
  reply: FastifyReply,
  event: TurnStreamEvent,
  signal: AbortSignal,
  sequence?: number,
) {
  if (!writeEvent(reply, event, sequence)) {
    const writeDeadline = AbortSignal.any([signal, AbortSignal.timeout(heartbeatMs)]);
    await once(reply.raw, 'drain', { signal: writeDeadline });
  }
}

function beginEventStream(
  request: FastifyRequest,
  reply: FastifyReply,
  abort: AbortController,
  activeStreams: Set<{ abort: AbortController; close: () => void }>,
) {
  const stop = () => abort.abort();
  const timer = setTimeout(stop, streamTimeoutMs).unref();
  const heartbeat = setInterval(() => {
    if (reply.raw.headersSent && !reply.raw.destroyed && !reply.raw.writableNeedDrain)
      reply.raw.write(': waiting\n\n');
  }, heartbeatMs).unref();
  reply.raw.once('close', stop);
  request.raw.once('aborted', stop);
  const active = { abort, close: () => reply.raw.destroy() };
  activeStreams.add(active);
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
  });
  // A client replaying at the live edge may need to wait for the next model token.
  reply.raw.flushHeaders();
  return () => {
    clearTimeout(timer);
    clearInterval(heartbeat);
    reply.raw.removeListener('close', stop);
    request.raw.removeListener('aborted', stop);
    activeStreams.delete(active);
    if (!reply.raw.destroyed) {
      if (abort.signal.aborted) reply.raw.destroy();
      else reply.raw.end();
    }
  };
}

function unsupportedTools(reply: FastifyReply) {
  return reply.code(400).send({ error: unsupportedToolsMessage });
}

function sendTurnError(reply: FastifyReply, error: TurnError) {
  return reply.code(error.status).send({ error: error.message });
}

export function createTurnHttpEndpoints(turns: TurnHttpOperations) {
  const activeStreams = new Set<{ abort: AbortController; close: () => void }>();
  let closing = false;

  function stop() {
    closing = true;
    for (const stream of activeStreams) {
      stream.abort.abort();
      stream.close();
    }
  }

  async function streamSavedTurn(
    request: FastifyRequest,
    reply: FastifyReply,
    input: { tenantId: string; agentId: string; runId: string; after?: number },
    prevalidated = false,
  ) {
    if (!prevalidated) {
      try {
        await turns.assertReadable({
          tenantId: input.tenantId,
          agentId: input.agentId,
          runId: input.runId,
        });
      } catch (error) {
        if (error instanceof TurnError) return sendTurnError(reply, error);
        throw error;
      }
    }

    if (closing) return reply.code(503).send(httpError.replicaUnavailable);
    if (reply.raw.destroyed) return;
    const abort = new AbortController();
    const finishStream = beginEventStream(request, reply, abort, activeStreams);
    try {
      for await (const row of turns.follow({ ...input, signal: abort.signal })) {
        abort.signal.throwIfAborted();
        const event = turnEventSchema.parse(row.event);
        await writeWithBackpressure(reply, event, abort.signal, row.sequence);
        if (event.type === 'finish' || event.type === 'error') break;
      }
    } catch {
      // Only the worker writes a terminal event. A journal or socket failure can be replayed.
      abort.abort();
    } finally {
      finishStream();
    }
  }

  const streamConversation: RouteHandler<typeof savedStreamSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    if (closing) return reply.code(503).send(httpError.replicaUnavailable);
    if (hasRequestedTools(request.body)) return unsupportedTools(reply);

    let started: { runId: string; conversationId: string };
    try {
      started = await turns.start({
        tenantId: request.tenantId,
        agentId: request.params.id,
        ...request.body,
      });
    } catch (error) {
      if (error instanceof TurnError) return sendTurnError(reply, error);
      throw error;
    }

    return streamSavedTurn(
      request,
      reply,
      {
        tenantId: request.tenantId,
        agentId: request.params.id,
        runId: started.runId,
        after: sequenceFromHeader(request.headers['last-event-id']),
      },
      true,
    );
  };

  const cancelConversationTurn: RouteHandler<typeof cancelTurnSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      await turns.cancel({
        tenantId: request.tenantId,
        agentId: request.params.id,
        requestId: request.params.requestId,
      });
      return reply.code(204).send(null);
    } catch (error) {
      if (error instanceof TurnError) return sendTurnError(reply, error);
      throw error;
    }
  };

  const followConversationTurn: RouteHandler<typeof followTurnSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

    return streamSavedTurn(request, reply, {
      tenantId: request.tenantId,
      agentId: request.params.id,
      runId: request.params.runId,
      after: sequenceFromHeader(request.headers['last-event-id']),
    });
  };

  const readConversationControl: RouteHandler<typeof readControlSchema> = async (
    request,
    reply,
  ) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    try {
      return await turns.readControl({ tenantId: request.tenantId, ...request.params });
    } catch (error) {
      if (error instanceof TurnError) return sendTurnError(reply, error);
      throw error;
    }
  };

  const updateConversationControl: RouteHandler<typeof updateControlSchema> = async (
    request,
    reply,
  ) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    if (request.body.action !== 'protection' && request.body.action !== 'steer') {
      return reply.code(400).send({ error: unsupportedControlMessage });
    }
    try {
      return await turns.updateControl(
        { tenantId: request.tenantId, ...request.params },
        request.body,
      );
    } catch (error) {
      if (error instanceof TurnError) return sendTurnError(reply, error);
      throw error;
    }
  };

  const streamAgentChat: RouteHandler<typeof statelessAgentStreamSchema> = async (
    request,
    reply,
  ) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    if (closing) return reply.code(503).send(httpError.replicaUnavailable);
    if (hasRequestedTools(request.body)) return unsupportedTools(reply);
    const abort = new AbortController();
    const finishStream = beginEventStream(request, reply, abort, activeStreams);
    try {
      const events = turns.streamChat({
        tenantId: request.tenantId,
        agentId: request.params.id,
        ...request.body,
        signal: abort.signal,
      });
      for await (const value of events) {
        abort.signal.throwIfAborted();
        const event = turnEventSchema.parse(value);
        await writeWithBackpressure(reply, event, abort.signal);
        if (event.type === 'finish' || event.type === 'error') break;
      }
    } catch (error) {
      if (!abort.signal.aborted && !reply.raw.destroyed) {
        const event: TurnStreamEvent = {
          type: 'error',
          error:
            error instanceof TurnError
              ? error.message
              : 'The agent could not complete the request.',
        };
        await writeWithBackpressure(reply, event, abort.signal).catch(() => {});
      }
    } finally {
      finishStream();
    }
  };

  async function completeRequest(
    request: FastifyRequest,
    reply: FastifyReply,
    input: TurnChatBody & { tenantId: string; agentId?: string },
  ) {
    if (closing) return reply.code(503).send(httpError.replicaUnavailable);
    if (reply.raw.destroyed) return;
    if (hasRequestedTools(input)) return unsupportedTools(reply);

    const abort = new AbortController();
    const disconnect = () => abort.abort();
    request.raw.once('aborted', disconnect);
    reply.raw.once('close', disconnect);
    try {
      return await turns.complete({ ...input, signal: abort.signal });
    } catch (error) {
      if (abort.signal.aborted) return;
      if (error instanceof TurnError) return sendTurnError(reply, error);
      throw error;
    } finally {
      request.raw.removeListener('aborted', disconnect);
      reply.raw.removeListener('close', disconnect);
    }
  }

  const completeAgentChat: RouteHandler<typeof completeAgentChatSchema> = async (
    request,
    reply,
  ) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    return completeRequest(request, reply, {
      tenantId: request.tenantId,
      agentId: request.params.id,
      ...request.body,
    });
  };

  const completeChat: RouteHandler<typeof completeChatSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    return completeRequest(request, reply, { tenantId: request.tenantId, ...request.body });
  };

  return {
    streamConversation: { schema: savedStreamSchema, handler: streamConversation },
    followConversationTurn: { schema: followTurnSchema, handler: followConversationTurn },
    cancelConversationTurn: { schema: cancelTurnSchema, handler: cancelConversationTurn },
    readConversationControl: { schema: readControlSchema, handler: readConversationControl },
    updateConversationControl: { schema: updateControlSchema, handler: updateConversationControl },
    streamAgentChat: { schema: statelessAgentStreamSchema, handler: streamAgentChat },
    completeAgentChat: { schema: completeAgentChatSchema, handler: completeAgentChat },
    completeChat: { schema: completeChatSchema, handler: completeChat },
    stop,
  };
}
