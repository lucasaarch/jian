/** Contracts shared by artifact model tools and the Desktop's conversation Inspector. */
import { z } from 'zod';

export const ARTIFACT_MAX_SOURCE = 400_000;

export const artifactTypeSchema = z.enum(['html', 'react', 'markdown', 'svg', 'mermaid']);
export const artifactVisibilitySchema = z.enum(['private', 'public']);

export const createArtifactSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  type: artifactTypeSchema,
  content: z.string().min(1).max(ARTIFACT_MAX_SOURCE),
});
export const listArtifactsSchema = z.strictObject({});

export const reviseArtifactSchema = z.strictObject({
  artifactId: z.uuid(),
  content: z.string().min(1).max(ARTIFACT_MAX_SOURCE),
  title: z.string().trim().min(1).max(120).optional(),
});

export const renameArtifactSchema = z.strictObject({
  artifactId: z.uuid(),
  title: z.string().trim().min(1).max(120),
});

export const setArtifactVisibilitySchema = z.strictObject({
  artifactId: z.uuid(),
  visibility: artifactVisibilitySchema,
});

export const deleteArtifactSchema = z.strictObject({ artifactId: z.uuid() });

export const artifactParamsSchema = z.object({
  agentId: z.uuid(),
  conversationId: z.uuid(),
  artifactId: z.uuid(),
});

export const artifactVersionParamsSchema = artifactParamsSchema.extend({
  version: z.string().regex(/^[1-9][0-9]{0,8}$/),
});

export const artifactSummarySchema = z.strictObject({
  id: z.uuid(),
  conversationId: z.uuid(),
  title: z.string(),
  type: artifactTypeSchema,
  visibility: artifactVisibilitySchema,
  version: z.number().int().min(1),
  publicPath: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const artifactVersionSchema = z.strictObject({
  artifactId: z.uuid(),
  version: z.number().int().min(1),
  content: z.string(),
  compiled: z.string().optional(),
  createdAt: z.iso.datetime(),
});

export const artifactVisibilityBodySchema = z.strictObject({
  visibility: artifactVisibilitySchema,
});
export const publicArtifactParamsSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export type ArtifactType = z.infer<typeof artifactTypeSchema>;
export type ArtifactSummary = z.infer<typeof artifactSummarySchema>;
export type ArtifactVersion = z.infer<typeof artifactVersionSchema>;
