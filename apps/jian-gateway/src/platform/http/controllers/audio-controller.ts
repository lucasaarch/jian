import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ProviderAccountSelectionError } from '../../../core/llm/ports.js';
import {
  AudioNotConfiguredError,
  audioInputTypes,
  type ConversationAudio,
  type GeneratedAudioStore,
  maxAudioBytes,
} from '../../../core/media/audio.js';
import type { HttpController } from '../http-controller.js';
import { errorResponseSchema, httpError, tenantRouteErrorResponses } from '../schemas/common.js';

const maxBase64Length = 4 * Math.ceil(maxAudioBytes / 3);
const audioSchema = { tags: ['Audio'], security: [{ bearerAuth: [] }] };

export class AudioController implements HttpController {
  constructor(
    private readonly deps: {
      conversationAudio: ConversationAudio;
      generatedAudioStore: GeneratedAudioStore;
    },
  ) {}

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.post(
      '/v1/media/transcriptions',
      {
        bodyLimit: maxBase64Length + 1024,
        schema: {
          ...audioSchema,
          operationId: 'transcribeAudio',
          summary: 'Transcribe a voice attachment using the configured audio account',
          body: z.strictObject({
            data: z.base64().min(4).max(maxBase64Length),
            mediaType: z.enum(audioInputTypes),
          }),
          response: {
            200: z.object({ text: z.string() }),
            ...tenantRouteErrorResponses,
            409: errorResponseSchema,
            502: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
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
          operationId: 'getGeneratedAudio',
          summary: 'Read audio generated for a conversation',
          params: z.object({ id: z.uuid() }),
          response: {
            200: z.string().meta({
              content: { 'audio/mpeg': { schema: { type: 'string', format: 'binary' } } },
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
