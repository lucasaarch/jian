/**
 * Stream voice events while the Desktop sends audio and typed messages through
 * the same tenant shard. Provider events wait for the ready frame. Client
 * disconnects, shard loss and slow readers all close the owned socket.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { verifyCloudDelegation } from '#gateway/features/cloud/cloud.js';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import { findEndedCall } from '#gateway/features/live-voice/history.js';
import {
  LiveVoiceError,
  type LiveVoiceEvent,
  liveLanguages,
  liveVoiceMessage,
  liveVoices,
  startLiveVoice,
} from '#gateway/features/live-voice/protocol.js';
import { findLiveSession } from '#gateway/features/live-voice/registry.js';
import { startLiveSession } from '#gateway/features/live-voice/sessions.js';
import { MediaConfigurationError } from '#gateway/features/media/types.js';
import { speechLanguageName } from '#gateway/features/media/voices.js';
import { ProviderSelectionError } from '#gateway/features/providers/accounts.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const maxBacklog = 192 * 1024;
const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};
const params = z.object({ sessionId: z.uuid() });
const optionsSchema = {
  operationId: 'listLiveVoiceOptions',
  summary: 'List voice presets and languages available for live calls',
  response: {
    ...tenantRouteErrorResponses,
    200: z.object({
      voices: z.object({ openai: z.array(z.string()), google: z.array(z.string()) }),
      languages: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
  },
};
const startSchema = {
  operationId: 'startLiveVoice',
  summary: 'Start an agent voice session and stream its events',
  body: startLiveVoice,
  response: {
    ...errors,
    200: z.string().meta({ content: { 'text/event-stream': { schema: { type: 'string' } } } }),
  },
};
const audioSchema = {
  operationId: 'sendLiveVoiceAudio',
  summary: 'Send frames of 24 kHz mono PCM16 to a voice session',
  params,
  body: z.strictObject({ frames: z.array(z.base64().min(4).max(6400)).min(1).max(4) }),
  response: { ...errors, 204: z.null() },
};
const messageSchema = {
  operationId: 'sendLiveVoiceMessage',
  summary: 'Send typed text or attachments to an active call',
  params,
  body: liveVoiceMessage,
  response: { ...errors, 202: z.object({ conversationId: z.uuid(), delegated: z.boolean() }) },
};
const endSchema = {
  operationId: 'endLiveVoice',
  summary: 'End a voice call and return its conversation',
  params,
  response: { ...errors, 200: z.object({ conversationId: z.uuid() }), 204: z.null() },
};

function sendError(reply: FastifyReply, error: unknown) {
  if (error instanceof LiveVoiceError || error instanceof TurnError)
    return reply.code(error.status).send({ error: error.message });
  if (error instanceof ProviderSelectionError || error instanceof MediaConfigurationError)
    return reply.code(409).send({ error: error.message });
  return reply.code(502).send({ error: 'The voice provider could not complete the request.' });
}

const options: RouteHandler<typeof optionsSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return {
    voices: { openai: [...liveVoices.openai], google: [...liveVoices.google] },
    languages: liveLanguages.map((id) => ({ id, label: speechLanguageName(id) })),
  };
};

const start: RouteHandler<typeof startSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const sessionId = randomUUID();
  const abort = new AbortController();
  const signal = request.replicaSignal
    ? AbortSignal.any([abort.signal, request.replicaSignal])
    : abort.signal;
  const stop = () => abort.abort();
  reply.raw.once('close', stop);

  let opening: string[] = [];
  let openingBytes = 0;
  let heartbeat: NodeJS.Timeout | undefined;
  let session: Awaited<ReturnType<typeof startLiveSession>> | undefined;
  const write = (data: string) => {
    if (!signal.aborted && reply.raw.writableLength + Buffer.byteLength(data) <= maxBacklog)
      reply.raw.write(data);
    else stop();
  };
  const emit = (event: LiveVoiceEvent) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    if (reply.raw.headersSent) write(data);
    else {
      openingBytes += Buffer.byteLength(data);
      if (openingBytes <= maxBacklog) opening.push(data);
      else stop();
    }
    if (event.type === 'error') stop();
  };
  try {
    const delegation = await verifyCloudDelegation(
      request.tenantId,
      request.raw.headers['x-jian-cloud-access'],
    );
    session = await startLiveSession(
      request.tenantId,
      sessionId,
      request.body,
      signal,
      emit,
      delegation,
    );
    if (signal.aborted) {
      reply.hijack();
      reply.raw.destroy();
      return;
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });
    write(`data: ${JSON.stringify({ type: 'ready', sessionId })}\n\n`);
    for (const frame of opening) write(frame);
    opening = [];
    heartbeat = setInterval(() => write(': keepalive\n\n'), 10_000);
    heartbeat.unref();
    if (!session.signal.aborted)
      await new Promise<void>((resolve) => {
        session?.signal.addEventListener('abort', () => resolve(), { once: true });
      });
  } catch (error) {
    if (signal.aborted) {
      reply.hijack();
      reply.raw.destroy();
      return;
    }
    return sendError(reply, error);
  } finally {
    stop();
    clearInterval(heartbeat);
    reply.raw.off('close', stop);
    if (reply.raw.headersSent && !reply.raw.destroyed) reply.raw.end();
    await session?.finish().catch(() => request.log.warn('Could not save the live call'));
  }
};

const audio: RouteHandler<typeof audioSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const session = findLiveSession(request.tenantId, request.params.sessionId);
  if (!session || session.signal.aborted) return reply.code(404).send(httpError.notFound);
  if (request.body.frames.some((frame) => Buffer.byteLength(frame, 'base64') % 2))
    return reply.code(400).send({ error: 'Live audio must contain whole PCM16 samples.' });

  for (const frame of request.body.frames) session.audio(frame);
  return reply.code(204).send(null);
};

const message: RouteHandler<typeof messageSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const session = findLiveSession(request.tenantId, request.params.sessionId);
  if (!session || session.signal.aborted) return reply.code(404).send(httpError.notFound);
  try {
    return reply.code(202).send(await session.message(request.body.id, request.body.content));
  } catch (error) {
    return sendError(reply, error);
  }
};

const end: RouteHandler<typeof endSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const session = findLiveSession(request.tenantId, request.params.sessionId);
  if (!session) {
    const ended = await findEndedCall(request.tenantId, request.params.sessionId);
    return ended ? reply.code(200).send(ended) : reply.code(204).send(null);
  }
  try {
    return reply.code(200).send(await session.finish());
  } catch {
    return reply.code(502).send({ error: 'The call ended, but its history could not be saved.' });
  }
};

export const liveEndpoints = {
  options: { schema: optionsSchema, handler: options },
  start: { schema: startSchema, handler: start },
  audio: { schema: audioSchema, handler: audio },
  message: { schema: messageSchema, handler: message },
  end: { schema: endSchema, handler: end },
};
