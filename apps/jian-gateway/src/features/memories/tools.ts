import { z } from 'zod';
import { defineTool } from '#gateway/features/runtime/tools.js';
import {
  deleteMemory,
  linkMemory,
  listMemories,
  memoryKey,
  memoryKind,
  memoryQuery,
  memoryWrite,
  readMemory,
  writeMemory,
} from './memories.js';

const key = z.strictObject({ key: memoryKey });
const relation = key.extend({ linkedKey: memoryKey });
export const memoryTools = [
  defineTool(
    'read_memories',
    'Search or list your saved memories and their exact keys.',
    z.strictObject({
      query: memoryQuery.optional(),
      kind: memoryKind.optional(),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    false,
    (scope, input) => listMemories(scope, { ...input, limit: input.limit ?? 8 }),
  ),
  defineTool('get_memory', 'Read a saved memory by its exact key.', key, false, (scope, { key }) =>
    readMemory(scope, key),
  ),
  defineTool(
    'remember',
    'Save or update a memory by its exact key. Search first to reuse the right key for related facts. For permanent memory, use flash=false and omit expiresInHours or pass null. Use flash=true for explicitly temporary memory.',
    memoryWrite.extend({
      key: memoryKey,
      flash: memoryWrite.shape.flash.nullable(),
      expiresInHours: memoryWrite.shape.expiresInHours.nullable(),
    }),
    true,
    (scope, { key, flash, expiresInHours, ...input }) =>
      writeMemory(scope, key, {
        ...input,
        flash: flash ?? undefined,
        // The explicit mode takes precedence when a model fills the optional expiry field.
        expiresInHours: flash === false ? undefined : (expiresInHours ?? undefined),
      }),
  ),
  defineTool(
    'forget_memory',
    'Delete a saved memory by its exact key.',
    key,
    true,
    async (scope, { key }) => {
      await deleteMemory(scope, key);
      return { deleted: key };
    },
  ),
  defineTool(
    'link_memories',
    'Link two memories for recall.',
    relation,
    true,
    (scope, { key, linkedKey }) => linkMemory(scope, key, linkedKey, true),
  ),
  defineTool(
    'unlink_memories',
    'Remove a link between two memories.',
    relation,
    true,
    (scope, { key, linkedKey }) => linkMemory(scope, key, linkedKey, false),
  ),
];
