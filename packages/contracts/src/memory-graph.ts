import { z } from 'zod';
import { connectionSchema, memoryKeySchema, memoryKindSchema } from './profile.js';
import { memoryRecordSchema } from './records.js';
export const edgeInputSchema = connectionSchema.extend({ source: memoryKeySchema });
export const edgeSchema = edgeInputSchema.extend({
  id: z.uuid(),
  origin: z.string(),
  createdAt: z.iso.datetime(),
  sourceSessionId: z.uuid().optional(),
});
export const graphQuerySchema = z.strictObject({
  q: z.string().max(200).optional(),
  focus: memoryKeySchema.optional(),
  kind: memoryKindSchema.optional(),
  projectId: z.uuid().optional(),
  at: z.iso.datetime().optional(),
  validAt: z.iso.datetime().optional(),
  cursor: z
    .string()
    .regex(/^\d{1,9}$/)
    .optional(),
  order: z.enum(['title', 'recent']).optional(),
  origin: z.enum(['owner', 'agent']).optional(),
  depth: z.enum(['1', '2', '3', '4']).optional(),
});
export const graphSchema = z.strictObject({
  nodes: z.array(memoryRecordSchema),
  edges: z.array(edgeSchema),
  next: z.string().optional(),
  groups: z.array(z.strictObject({ kind: memoryKindSchema, count: z.number() })),
  pending: z.number(),
});
export const evidenceSchema = z.strictObject({
  version: z.number(),
  origin: z.string(),
  sessionId: z.uuid().optional(),
  runId: z.uuid().optional(),
  messageId: z.uuid().optional(),
  createdAt: z.iso.datetime(),
});
export const recallSchema = z.strictObject({
  key: memoryKeySchema,
  version: z.number(),
  content: z.string(),
  runId: z.uuid(),
  sessionId: z.uuid(),
  reason: z.string(),
  path: z.array(edgeSchema),
  sources: z.array(z.uuid()),
  createdAt: z.iso.datetime(),
});
export const conflictSchema = z.strictObject({
  id: z.uuid(),
  key: memoryKeySchema,
  other: memoryKeySchema.optional(),
  proposal: z.string(),
  sources: z.array(z.uuid()),
  current: z.string(),
  version: z.number(),
  reason: z.string(),
  createdAt: z.iso.datetime(),
});
export const resolutionSchema = z.strictObject({
  choice: z.enum(['accept', 'dismiss', 'both']),
  expectedVersion: z.number().int().positive(),
  context: z.string().trim().min(1).max(4000).optional(),
});
export const mergeSchema = z.strictObject({
  source: memoryKeySchema,
  target: memoryKeySchema,
  sourceVersion: z.number().int().positive(),
  targetVersion: z.number().int().positive(),
  content: z.string().trim().min(1).max(4000),
});
export type MemoryEdge = z.infer<typeof edgeSchema>;
export type MemoryGraph = z.infer<typeof graphSchema>;
export type GraphQuery = z.infer<typeof graphQuerySchema>;
export type MemoryRecall = z.infer<typeof recallSchema>;
export type MemoryConflict = z.infer<typeof conflictSchema>;
export type MemoryInput = z.infer<typeof import('./profile.js').memorySchema>;
export type MemoryMerge = z.infer<typeof mergeSchema>;
export type MemoryResolution = z.infer<typeof resolutionSchema>;

// The explorer pages by key. An edge may point into a later page.
export const mapQuerySchema = graphQuerySchema
  .pick({ q: true, kind: true, origin: true, projectId: true, at: true })
  .extend({ after: memoryKeySchema.optional() });
export const memoryMapSchema = z.strictObject({
  nodes: z.array(
    z.strictObject({
      key: memoryKeySchema,
      title: z.string(),
      kind: memoryKindSchema,
      importance: z.number(),
      disputed: z.boolean(),
    }),
  ),
  edges: z.array(edgeSchema.pick({ source: true, target: true, relation: true })),
  pending: z.number(),
  next: memoryKeySchema.optional(),
});
export type MemoryMap = z.infer<typeof memoryMapSchema>;
export type MapQuery = z.infer<typeof mapQuerySchema>;
