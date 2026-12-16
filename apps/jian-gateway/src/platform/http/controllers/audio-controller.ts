import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ProviderAccountSelectionError } from '#gateway/core/llm/ports.js';
import {
  type AudioGateway,
  AudioNotConfiguredError,
  audioInputTypes,
  type ConversationAudio,
  type GeneratedAudioStore,
  maxAudioBytes,
} from '#gateway/core/media/audio.js';
import { speechProviders } from '#gateway/core/media/speech-selection.js';
import type { Agents } from '#gateway/features/agents.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const maxBase64Length = 4 * Math.ceil(maxAudioBytes / 3);
const audioSchema = { tags: ['Audio'], security: [{ bearerAuth: [] }] };

export class AudioController implements HttpController {
  constructor(
    private readonly deps: {
      readAgents: Pick<Agents, 'findOptional'>;
      audioGateway: Pick<AudioGateway, 'listVoices'>;
      conversationAudio: ConversationAudio;
      generatedAudioStore: GeneratedAudioStore;
    },
  ) {}

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      '/v1/media/voices',
      {
        schema: {
          ...audioSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'listSpeechVoices',
          summary: 'List voices available for an active speech provider account',
          querystring: z.strictObject({ provider: z.enum(speechProviders), accountId: z.uuid() }),
          response: {
            200: z.array(
              z.object({ id: z.string(), label: z.string(), language: z.string().optional() }),
            ),
            502: errorResponseSchema,
            ...tenantRouteErrorResponses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { provider, accountId } = request.query;
        try {
          return await this.deps.audioGateway.listVoices(request.tenantId, provider, accountId);
        } catch (error) {
          if (error instanceof ProviderAccountSelectionError) {
            return reply.code(400).send({ error: error.message });
          }
          return reply.code(502).send({ error: 'Could not load voices from this provider.' });
        }
      },
    );

    routes.post(
      '/v1/media/transcriptions',
      {
        bodyLimit: maxBase64Length + 1024,
        schema: {
          ...audioSchema,
          'x-jian-desktop': 'gateway',
          operationId: 'transcribeAudio',
          summary: 'Transcribe a voice attachment using the configured audio account',
          querystring: z.strictObject({ agentId: z.uuid().optional() }),
          body: z.strictObject({
            data: z.base64().min(4).max(maxBase64Length),
            mediaType: z.enum(audioInputTypes),
          }),
          response: {
            200: z.object({ text: z.string() }),
            ...tenantRouteErrorResponses,
            404: errorResponseSchema,
            409: errorResponseSchema,
            502: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const { agentId } = request.query;
        if (agentId && !(await this.deps.readAgents.findOptional(request.tenantId, agentId))) {
          return reply.code(404).send(httpError.notFound);
        }
        if (Buffer.byteLength(request.body.data, 'base64') > maxAudioBytes) {
          return reply.code(400).send({ error: 'Audio attachments can be up to 10 MB.' });
        }
        const abort = new AbortController();
        const disconnect = () => abort.abort();
        reply.raw.once('close', disconnect);
        try {
          const text = await this.deps.conversationAudio.transcribe(
            request.tenantId,
            request.body,
            abort.signal,
            agentId,
          );
          return { text };
        } catch (error) {
          if (abort.signal.aborted) return reply.hijack();
          if (
            error instanceof AudioNotConfiguredError ||
            error instanceof ProviderAccountSelectionError
          ) {
            return reply.code(409).send({ error: error.message });
          }
          return reply
            .code(502)
            .send({ error: 'Could not transcribe the audio with the configured provider.' });
        } finally {
          reply.raw.off('close', disconnect);
        }
      },
    );

    routes.get(
      '/v1/media/audio/:id',
      {
        schema: {
          ...audioSchema,
          'x-jian-desktop': 'gateway',
          'x-jian-desktop-media': 'audio',
          operationId: 'getGeneratedAudio',
          summary: 'Read audio generated for a conversation',
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.string().meta({
              content: {
                'audio/mpeg': { schema: { type: 'string', format: 'binary' } },
                'audio/wav': { schema: { type: 'string', format: 'binary' } },
              },
            }),
            404: errorResponseSchema,
            ...tenantRouteErrorResponses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const audio = await this.deps.generatedAudioStore.read(request.tenantId, request.params.id);
        if (!audio) return reply.code(404).send(httpError.notFound);
        const binaryReply: FastifyReply = reply;
        return binaryReply
          .type(audio.mimeType)
          .header('cache-control', 'private, no-store')
          .header('x-content-type-options', 'nosniff')
          .send(Buffer.from(audio.bytes));
      },
    );
  }
}
