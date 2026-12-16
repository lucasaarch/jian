import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ArchivedAgentError } from '#gateway/core/llm/complete-agent-chat.js';
import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import { LlmConversationNotFoundError } from '#gateway/core/llm/conversation-ports.js';
import { ProviderAccountSelectionError } from '#gateway/core/llm/ports.js';
import type { LiveConversation, LiveVoiceEvent } from '#gateway/core/media/live-conversation.js';
import { liveLanguages, liveVoices } from '#gateway/core/media/live-voice-provider.js';
import { speechLanguageName } from '#gateway/core/media/speech-selection.js';
import { AgentNotFoundError } from '#gateway/features/agents.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';
import { liveVoiceMessage, liveVoiceSelection } from '#gateway/platform/http/schemas/live-voice.js';
import { providerKind } from '#gateway/platform/http/schemas/llm.js';

const liveSchema = { tags: ['Audio'], security: [{ bearerAuth: [] }] };
const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};

export class LiveVoiceController implements HttpController {
  constructor(private readonly deps: { liveConversation: Pick<LiveConversation, 'connect'> }) {}

  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    const shutdown = new AbortController();
    const sessions = new Map<
      string,
      {
        tenantId: string;
        signal: AbortSignal;
        audio(data: string): void;
        message: Awaited<ReturnType<LiveConversation['connect']>>['message'];
        finish(): Promise<{ conversationId: string } | undefined>;
      }
    >();
    const active = new Set<string>();
    app.addHook('preClose', async () => shutdown.abort());

    routes.get(
      '/v1/media/live/options',
      {
        schema: {
          ...liveSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'listLiveVoiceOptions',
          summary: 'List bundled presets and default languages for live calls',
          response: {
            200: z.object({
              voices: z.object({
                openai: z.array(z.string()),
                google: z.array(z.string()),
              }),
              languages: z.array(z.object({ id: z.string(), label: z.string() })),
            }),
            ...tenantRouteErrorResponses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return {
          voices: {
            openai: [...liveVoices.openai],
            google: [...liveVoices.google],
          },
          languages: liveLanguages.map((id) => ({ id, label: speechLanguageName(id) })),
        };
      },
    );

    routes.post(
      '/v1/media/live',
      {
        schema: {
          ...liveSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'startLiveVoice',
          summary: 'Start an agent voice session and stream its events',
          body: liveVoiceSelection.extend({
            agentId: z.uuid(),
            conversationId: z.uuid().optional(),
            backend: z
              .strictObject({
                provider: providerKind,
                accountId: z.uuid(),
                modelId: z.string().min(1).max(200),
              })
              .optional(),
          }),
          response: {
            200: z
              .string()
              .meta({ content: { 'text/event-stream': { schema: { type: 'string' } } } }),
            ...errors,
          },
        },
      },
      async (request, reply) => {
        const { tenantId } = request;
        if (!tenantId) return reply.code(401).send(httpError.unauthorized);
        if (active.has(tenantId))
          return reply
            .code(409)
            .send({ error: 'End the current live session before starting another.' });
        active.add(tenantId);
        const sessionId = randomUUID();
        const abort = new AbortController();
        const stop = () => abort.abort();
        const signal = AbortSignal.any([
          abort.signal,
          shutdown.signal,
          AbortSignal.timeout(60 * 60_000),
        ]);
        reply.raw.once('close', stop);
        const ended = signal.aborted
          ? Promise.resolve()
          : new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            );
        function emit(event: LiveVoiceEvent | { type: 'ready'; sessionId: string }) {
          if (signal.aborted || !reply.raw.headersSent) return;
          if (reply.raw.writableLength > 192 * 1024) {
            stop();
            return;
          }
          reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
          if (event.type === 'error') stop();
        }
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let finish: (() => Promise<{ conversationId: string } | undefined>) | undefined;
        try {
          const connection = await this.deps.liveConversation.connect({
            ...request.body,
            tenantId,
            signal,
            emit,
          });
          if (signal.aborted) {
            reply.hijack();
            reply.raw.destroy();
            return;
          }
          finish = () => {
            stop();
            return connection.finish();
          };
          sessions.set(sessionId, {
            tenantId,
            signal,
            audio: connection.audio,
            message: connection.message,
            finish,
          });
          reply.hijack();
          reply.raw.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            'x-accel-buffering': 'no',
          });
          emit({ type: 'ready', sessionId });
          heartbeat = setInterval(() => {
            if (reply.raw.writableLength > 192 * 1024) stop();
            else reply.raw.write(': keepalive\n\n');
          }, 10_000);
          heartbeat.unref();
          await ended;
        } catch (error) {
          if (signal.aborted) {
            reply.hijack();
            reply.raw.destroy();
            return;
          }
          if (error instanceof AgentNotFoundError || error instanceof LlmConversationNotFoundError)
            return reply.code(404).send(httpError.notFound);
          if (
            error instanceof ProviderAccountSelectionError ||
            error instanceof ArchivedAgentError ||
            error instanceof InvalidChatRequestError
          )
            return reply.code(409).send({ error: error.message });
          return reply
            .code(502)
            .send({ error: 'Could not start a session with the voice provider.' });
        } finally {
          stop();
          if (heartbeat) clearInterval(heartbeat);
          reply.raw.off('close', stop);
          if (reply.raw.headersSent && !reply.raw.destroyed) reply.raw.end();
          try {
            await finish?.();
          } catch {
            request.log.warn('Could not save the live call');
          } finally {
            sessions.delete(sessionId);
            active.delete(tenantId);
          }
        }
      },
    );

    routes.post(
      '/v1/media/live/:sessionId/audio',
      {
        bodyLimit: 30_000,
        schema: {
          ...liveSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'sendLiveVoiceAudio',
          summary: 'Send a chunk of 24 kHz mono PCM16 to a live voice session',
          params: z.object({ sessionId: z.uuid() }),
          body: z.strictObject({ frames: z.array(z.base64().min(4).max(6400)).min(1).max(4) }),
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const session = sessions.get(request.params.sessionId);
        if (!session || session.tenantId !== request.tenantId || session.signal.aborted)
          return reply.code(404).send(httpError.notFound);
        if (request.body.frames.some((frame) => Buffer.byteLength(frame, 'base64') % 2))
          return reply.code(400).send({ error: 'Live audio must contain whole PCM16 samples.' });
        for (const frame of request.body.frames) session.audio(frame);
        return reply.code(204).send(null);
      },
    );

    routes.post(
      '/v1/media/live/:sessionId/message',
      {
        bodyLimit: 14_100_000,
        schema: {
          ...liveSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'sendLiveVoiceMessage',
          summary: 'Send a typed message or attachments to an active live voice session',
          params: z.object({ sessionId: z.uuid() }),
          body: liveVoiceMessage,
          response: {
            202: z.object({ conversationId: z.uuid(), delegated: z.boolean() }),
            ...errors,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const session = sessions.get(request.params.sessionId);
        if (!session || session.tenantId !== request.tenantId || session.signal.aborted)
          return reply.code(404).send(httpError.notFound);
        try {
          return reply.code(202).send(await session.message(request.body.id, request.body.content));
        } catch (error) {
          if (session.signal.aborted || error instanceof LlmConversationNotFoundError)
            return reply.code(404).send(httpError.notFound);
          if (error instanceof InvalidChatRequestError)
            return reply.code(409).send({ error: error.message });
          throw error;
        }
      },
    );

    routes.delete(
      '/v1/media/live/:sessionId',
      {
        schema: {
          ...liveSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'endLiveVoice',
          summary: 'End a live voice session',
          params: z.object({ sessionId: z.uuid() }),
          response: { 200: z.object({ conversationId: z.uuid() }), 204: z.null(), ...errors },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const session = sessions.get(request.params.sessionId);
        if (session?.tenantId !== request.tenantId) return reply.code(204).send(null);
        try {
          const saved = await session.finish();
          return saved ? reply.code(200).send(saved) : reply.code(204).send(null);
        } catch {
          return reply
            .code(502)
            .send({ error: 'The call ended, but its history could not be saved.' });
        }
      },
    );
  }
}
