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
    'Search or list saved memories when explicitly requested, or to find a needed entry absent from Recalled agent memories and successful prior reads. Reuse a successful result for the same request; repeat only when memory state may have changed or the user asks to refresh it. Follow nextOffset to complete a paginated list.',
    z.strictObject({
      query: memoryQuery.optional(),
      kind: memoryKind.optional(),
      limit: z.number().int().min(1).max(20).optional(),
      offset: z.number().int().min(0).max(1_000_000).optional(),
    }),
    false,
    (scope, input) =>
      listMemories(scope, { ...input, limit: input.limit ?? 8, offset: input.offset ?? 0 }),
  ),
  defineTool(
    'get_memory',
    'Read a saved memory by its exact key when the current content is absent, may have changed, or the user asks to inspect it. Reuse a successful result for the same request unless the user asks to refresh it.',
    key,
    false,
    (scope, { key }) => readMemory(scope, key),
  ),
  defineTool(
    'remember',
    'Save or update a memory by its exact key. Check Recalled agent memories and successful prior reads first; search with read_memories only when a related key is absent, following nextOffset until found or no pages remain. For permanent memory, use flash=false and omit expiresInHours or pass null. Use flash=true for explicitly temporary memory.',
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
