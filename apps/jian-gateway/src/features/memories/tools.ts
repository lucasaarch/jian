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
const version = z.number().int().min(1).max(2147483647);
const relation = key.extend({ linkedKey: memoryKey });
export const memoryTools = [
  defineTool(
    'read_memories',
    'Search or list your saved memories, with their exact keys and versions.',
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
    'Save a fact the user wants remembered. Use version 0 for a new key, or the version returned by get_memory for an update.',
    memoryWrite.extend({ key: memoryKey }),
    true,
    (scope, { key, ...input }) => writeMemory(scope, key, input),
  ),
  defineTool(
    'forget_memory',
    'Delete a saved memory using the current version.',
    key.extend({ expectedVersion: version }),
    true,
    async (scope, { key, expectedVersion }) => {
      await deleteMemory(scope, key, expectedVersion);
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
