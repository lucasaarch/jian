/** Tenant-scoped conversation artifact routes and the read-only public share endpoint. */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { artifactPolicy } from '#gateway/features/artifacts/document.js';
import {
  artifactParamsSchema,
  artifactSummarySchema,
  artifactVersionParamsSchema,
  artifactVersionSchema,
  artifactVisibilityBodySchema,
  publicArtifactParamsSchema,
} from '#gateway/features/artifacts/protocol.js';
import { ArtifactSourceError } from '#gateway/features/artifacts/runtime.js';
import {
  listConversationArtifacts,
  readArtifactDocument,
  readArtifactVersion,
  readPublishedArtifact,
  setConversationArtifactVisibility,
} from '#gateway/features/artifacts/storage.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const tenantErrors = {
  ...tenantRouteErrorResponses,
  400: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const conversationParams = z.object({ agentId: z.uuid(), conversationId: z.uuid() });

const listSchema = {
  operationId: 'listConversationArtifacts',
  summary: 'List artifacts created in a conversation',
  params: conversationParams,
  response: { 200: z.array(artifactSummarySchema), ...tenantErrors },
};
const versionSchema = {
  operationId: 'getConversationArtifactVersion',
  summary: 'Read one immutable artifact source version',
  params: artifactVersionParamsSchema,
  response: { 200: artifactVersionSchema, ...tenantErrors },
};
const documentSchema = {
  operationId: 'getConversationArtifactDocument',
  summary: 'Read the isolated preview document for one artifact version',
  params: artifactVersionParamsSchema,
  response: { 200: z.strictObject({ document: z.string() }), ...tenantErrors },
};
const previewSchema = {
  operationId: 'previewConversationArtifact',
  'x-jian-desktop': 'gateway',
  'x-jian-desktop-media': 'artifact',
  summary: 'Preview one artifact version in an isolated frame',
  params: artifactVersionParamsSchema,
  response: {
    200: z.string().meta({ content: { 'text/html': { schema: { type: 'string' } } } }),
    ...tenantErrors,
  },
};
const visibilitySchema = {
  operationId: 'setConversationArtifactVisibility',
  summary: 'Make an artifact private or rotate its public share link',
  params: artifactParamsSchema,
  body: artifactVisibilityBodySchema,
  response: { 200: artifactSummarySchema, ...tenantErrors },
};
const publishedSchema = {
  operationId: 'getPublishedArtifact',
  summary: 'Read an artifact through its current public share link',
  params: publicArtifactParamsSchema,
  response: {
    200: z.string().meta({ content: { 'text/html': { schema: { type: 'string' } } } }),
    404: errorResponseSchema,
  },
};

function scope(request: {
  tenantId: string | null;
  params: { agentId: string; conversationId: string };
}) {
  return request.tenantId
    ? {
        tenantId: request.tenantId,
        agentId: request.params.agentId,
        conversationId: request.params.conversationId,
      }
    : undefined;
}

const list: RouteHandler<typeof listSchema> = async (request, reply) => {
  const owner = scope(request);
  if (!owner) return reply.code(401).send(httpError.unauthorized);
  return listConversationArtifacts(owner);
};

const version: RouteHandler<typeof versionSchema> = async (request, reply) => {
  const owner = scope(request);
  if (!owner) return reply.code(401).send(httpError.unauthorized);
  try {
    const found = await readArtifactVersion(
      owner,
      request.params.artifactId,
      Number(request.params.version),
    );
    return found ?? reply.code(404).send(httpError.notFound);
  } catch (error) {
    if (error instanceof ArtifactSourceError) return reply.code(400).send({ error: error.message });
    throw error;
  }
};

const document: RouteHandler<typeof documentSchema> = async (request, reply) => {
  const owner = scope(request);
  if (!owner) return reply.code(401).send(httpError.unauthorized);
  try {
    const found = await readArtifactDocument(
      owner,
      request.params.artifactId,
      Number(request.params.version),
    );
    return found ? { document: found } : reply.code(404).send(httpError.notFound);
  } catch (error) {
    if (error instanceof ArtifactSourceError) return reply.code(400).send({ error: error.message });
    throw error;
  }
};

const preview: RouteHandler<typeof previewSchema> = async (request, reply) => {
  const owner = scope(request);
  if (!owner) return reply.code(401).send(httpError.unauthorized);
  try {
    const found = await readArtifactDocument(
      owner,
      request.params.artifactId,
      Number(request.params.version),
    );
    if (!found) return reply.code(404).send(httpError.notFound);
    return sendDocument(reply, found, "'self'");
  } catch (error) {
    if (error instanceof ArtifactSourceError) return reply.code(400).send({ error: error.message });
    throw error;
  }
};

const visibility: RouteHandler<typeof visibilitySchema> = async (request, reply) => {
  const owner = scope(request);
  if (!owner) return reply.code(401).send(httpError.unauthorized);
  const result = await setConversationArtifactVisibility(
    owner,
    request.params.artifactId,
    request.body.visibility,
  );
  if (!result) return reply.code(404).send(httpError.notFound);
  if ('error' in result) return reply.code(409).send({ error: result.error });
  return result;
};

function sendDocument(reply: FastifyReply, document: string, ancestors: "'self'" | "'none'") {
  return reply
    .type('text/html; charset=utf-8')
    .header('Content-Security-Policy', artifactPolicy(ancestors))
    .header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer')
    .header('X-Content-Type-Options', 'nosniff')
    .send(Buffer.from(document, 'utf8'));
}

const published: RouteHandler<typeof publishedSchema> = async (request, reply) => {
  const found = await readPublishedArtifact(request.params.token);
  if (!found) return reply.code(404).send(httpError.notFound);
  return sendDocument(reply, found.document, "'none'");
};

export const artifactEndpoints = {
  list: { schema: listSchema, handler: list },
  version: { schema: versionSchema, handler: version },
  document: { schema: documentSchema, handler: document },
  preview: { schema: previewSchema, handler: preview },
  visibility: { schema: visibilitySchema, handler: visibility },
  published: { schema: publishedSchema, handler: published },
};
