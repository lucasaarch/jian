/** Desktop media routes, including tenant-scoped attachments and configured transcription. */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { readTurnAgent, TurnError } from '#gateway/features/conversations/turn-state.js';
import { speechProviders } from '#gateway/features/defaults/settings.js';
import { speechVoices, transcribeAudio } from '#gateway/features/media/generation.js';
import { readFile, readGeneratedFile } from '#gateway/features/media/storage.js';
import {
  audioInputTypes,
  generatedAudioTypes,
  generatedImageTypes,
  MediaConfigurationError,
  maxAudioBytes,
} from '#gateway/features/media/types.js';
import { ProviderSelectionError } from '#gateway/features/providers/accounts.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};

function binary(types: readonly string[]) {
  return z.string().meta({
    content: Object.fromEntries(
      types.map((mime) => [mime, { schema: { type: 'string', format: 'binary' } }]),
    ),
  });
}

const fileSchema = {
  operationId: 'downloadConversationFile',
  summary: 'Download an attachment from this conversation',
  params: z.object({ agentId: z.uuid(), conversationId: z.uuid(), fileId: z.uuid() }),
  response: { ...errors, 200: binary(['application/octet-stream']) },
};
const imageSchema = {
  operationId: 'getGeneratedImage',
  'x-jian-desktop-media': 'image',
  summary: 'Read an image generated for a conversation',
  params: z.object({ id: z.uuid() }),
  response: { ...errors, 200: binary(generatedImageTypes) },
} as const;
const audioSchema = {
  operationId: 'getGeneratedAudio',
  'x-jian-desktop-media': 'audio',
  summary: 'Read audio generated for a conversation',
  params: imageSchema.params,
  response: { ...errors, 200: binary(generatedAudioTypes) },
} as const;
const voicesSchema = {
  operationId: 'listSpeechVoices',
  summary: 'List voices available for an active speech provider account',
  querystring: z.strictObject({ provider: speechProviders, accountId: z.uuid() }),
  response: {
    ...errors,
    200: z.array(z.object({ id: z.string(), label: z.string(), language: z.string().optional() })),
  },
};
const transcribeSchema = {
  operationId: 'transcribeAudio',
  summary: 'Transcribe a voice attachment using the configured audio account',
  querystring: z.object({ agentId: z.uuid().optional() }),
  body: z.strictObject({
    data: z
      .base64()
      .min(4)
      .max(4 * Math.ceil(maxAudioBytes / 3)),
    mediaType: z.enum(audioInputTypes),
  }),
  response: { ...errors, 200: z.object({ text: z.string() }) },
};

function sendBinary(reply: FastifyReply, content: Buffer, mimeType: string) {
  return reply
    .type(mimeType)
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .send(content);
}

function mediaFailure(reply: FastifyReply, error: unknown, message: string) {
  if (error instanceof TurnError && error.status === 404)
    return reply.code(404).send(httpError.notFound);
  if (
    error instanceof ProviderSelectionError ||
    error instanceof MediaConfigurationError ||
    error instanceof TurnError
  )
    return reply.code(409).send({ error: error.message });
  return reply.code(502).send({ error: message });
}

const file: RouteHandler<typeof fileSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const { agentId, conversationId, fileId } = request.params;
  const saved = await readFile({ tenantId: request.tenantId, agentId, conversationId }, fileId);
  if (!saved) return reply.code(404).send(httpError.notFound);
  reply.header('content-disposition', 'attachment');
  return sendBinary(reply, saved.content, 'application/octet-stream');
};

const image: RouteHandler<typeof imageSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const image = await readGeneratedFile(request.tenantId, request.params.id, generatedImageTypes);
  return image
    ? sendBinary(reply, image.content, image.mimeType)
    : reply.code(404).send(httpError.notFound);
};

const audio: RouteHandler<typeof audioSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  const audio = await readGeneratedFile(request.tenantId, request.params.id, generatedAudioTypes);
  return audio
    ? sendBinary(reply, audio.content, audio.mimeType)
    : reply.code(404).send(httpError.notFound);
};

const voices: RouteHandler<typeof voicesSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    const { provider, accountId } = request.query;
    return await speechVoices(request.tenantId, provider, accountId, AbortSignal.timeout(15_000));
  } catch (error) {
    return mediaFailure(reply, error, 'Could not load voices from this provider.');
  }
};

const transcribe: RouteHandler<typeof transcribeSchema> = async (request, reply) => {
  const { tenantId } = request;
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  const { agentId } = request.query;
  if (Buffer.byteLength(request.body.data, 'base64') > maxAudioBytes)
    return reply.code(400).send({ error: 'Audio attachments can be up to 10 MB.' });

  const abort = new AbortController();
  const stop = () => abort.abort();
  reply.raw.once('close', stop);
  try {
    if (agentId) await readTurnAgent({ tenantId, agentId });
    return { text: await transcribeAudio(tenantId, agentId, request.body, abort.signal) };
  } catch (error) {
    if (abort.signal.aborted) return reply.hijack();
    return mediaFailure(
      reply,
      error,
      'Could not transcribe the audio with the configured provider.',
    );
  } finally {
    reply.raw.off('close', stop);
  }
};

export const mediaEndpoints = {
  file: { schema: fileSchema, handler: file },
  image: { schema: imageSchema, handler: image },
  audio: { schema: audioSchema, handler: audio },
  voices: { schema: voicesSchema, handler: voices },
  transcribe: { schema: transcribeSchema, handler: transcribe },
};
