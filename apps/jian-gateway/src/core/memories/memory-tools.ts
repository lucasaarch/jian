import { z } from 'zod';
import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import { mcpProgramTool } from '#gateway/core/runtime/mcp-program.js';
import type { RuntimeToolCall } from '#gateway/core/runtime/run-progress.js';
import { toolInputSchema } from '#gateway/core/runtime/runtime-tools.js';
import {
  type CatalogEntry,
  findCatalogEntries,
  type ToolCatalogSession,
} from '#gateway/core/runtime/tool-catalog.js';
import type { AgentMemories } from './agent-memories.js';
import { type Memory, MemoryError, type MemoryScope } from './memory.js';
import {
  memoryKey,
  memoryKind,
  memoryQueryText,
  memoryWrite,
  savedVersion,
} from './memory-input.js';

const searchName = 'search_memory_tools';
const callName = 'call_memory_tool';
const query = memoryQueryText.min(1);
const readArgs = z.strictObject({ key: memoryKey });
const relation = readArgs.extend({ linkedKey: memoryKey });
const searchInput = z.strictObject({ query });
const callInput = z.strictObject({
  id: z.string().max(160),
  // JSON object keys are already strings, and each memory action validates its own arguments.
  arguments: z.looseObject({}),
});

export const memoryProgramTool: LlmToolSpec = {
  ...mcpProgramTool,
  name: 'run_memory_program',
  description:
    'Chain memory calls in JavaScript and return compact JSON. Declare the exact IDs from search_memory_tools in tools. In the function body, mcp.call(id, args) returns each result synchronously.',
};

export const memoryTools: LlmToolSpec[] = [
  {
    name: searchName,
    description:
      'Discover tools to find, read, save, link, or delete this agent’s permanent and flash memories. Use query "all" for the full kit.',
    inputSchema: toolInputSchema(searchInput),
  },
  {
    name: callName,
    description: 'Call a memory tool with the exact ID and arguments from search_memory_tools.',
    inputSchema: toolInputSchema(callInput),
  },
];

type MemoryAction = CatalogEntry & {
  execute: (memories: AgentMemories, scope: MemoryScope, args: unknown) => Promise<unknown>;
};

function action<T>(
  name: string,
  description: string,
  schema: z.ZodType<T>,
  execute: (memories: AgentMemories, scope: MemoryScope, args: T) => Promise<unknown>,
): MemoryAction {
  return {
    id: `memory.${name}`,
    name,
    description,
    inputSchema: toolInputSchema(schema),
    execute: (memories, scope, args) => {
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        throw new MemoryError('invalid', 'Arguments do not match the memory tool schema.');
      return execute(memories, scope, parsed.data);
    },
  };
}

const metadata = ({ key, version, updatedAt, expiresAt, links }: Memory) => ({
  key,
  version,
  updatedAt,
  expiresAt,
  links,
});
const actions = [
  action(
    'read_memories',
    'Search or list active memories with previews and versions. Use get_memory to read the full Markdown for a key.',
    z.strictObject({
      query: query.optional(),
      kind: memoryKind.optional(),
      limit: z.number().int().min(1).max(20).optional(),
      offset: z.number().int().nonnegative().optional(),
    }),
    async (memories, scope, { limit = 8, ...input }) => {
      const page = await memories.list(scope, { ...input, limit });
      return {
        ...page,
        items: page.items.map((memory) => ({
          ...metadata(memory),
          preview: Array.from(memory.content).slice(0, 240).join(''),
        })),
      };
    },
  ),
  action(
    'get_memory',
    'Read the full Markdown and current version of an active memory by exact key.',
    readArgs,
    (memories, scope, { key }) => memories.read(scope, key),
  ),
  action(
    'remember',
    'Create with expectedVersion 0 or update at the version read. Flash lasts 1–24 hours, 24 by default. Omit flash fields to keep the existing lifetime. Set flash false to make a flash memory permanent.',
    memoryWrite.extend({ key: memoryKey }),
    async (memories, scope, { key, ...input }) => metadata(await memories.write(scope, key, input)),
  ),
  action(
    'forget_memory',
    'Delete an active memory and its links using the current version.',
    readArgs.extend({ expectedVersion: savedVersion }),
    async (memories, scope, { key, expectedVersion }) => {
      await memories.forget(scope, key, expectedVersion);
      return { deleted: key };
    },
  ),
  action(
    'link_memories',
    'Link two memories so a relevant entry can bring its neighbour into recall.',
    relation,
    async (memories, scope, { key, linkedKey }) =>
      metadata(await memories.link(scope, key, linkedKey, true)),
  ),
  action(
    'unlink_memories',
    'Remove the recall link between two memories.',
    relation,
    async (memories, scope, { key, linkedKey }) =>
      metadata(await memories.link(scope, key, linkedKey, false)),
  ),
];
const entries = actions.map(({ execute: _, ...entry }) => entry);

export function memoryToolSession(memories: AgentMemories, scope: MemoryScope): ToolCatalogSession {
  return {
    list: async () => entries,
    async invoke(id, input, options) {
      options?.signal.throwIfAborted();
      const tool = actions.find((tool) => tool.id === id);
      if (!tool) return { output: { error: 'That memory tool is not available.' }, isError: true };
      try {
        return { output: { data: await tool.execute(memories, scope, input) } };
      } catch (error) {
        if (error instanceof MemoryError)
          return { output: { error: error.message }, isError: true };
        return {
          output: {
            error:
              'Memory operation could not be confirmed. Check the current state before retrying.',
          },
          isError: true,
          uncertain: true,
        };
      }
    },
    close: async () => {},
  };
}

export async function executeMemoryTool(session: ToolCatalogSession, call: RuntimeToolCall) {
  if (call.toolName === searchName) {
    const input = searchInput.safeParse(call.input);
    if (!input.success)
      return { output: { error: 'Provide a short search query.' }, isError: true };
    const entries = await session.list();
    return { output: { matches: findCatalogEntries(entries, input.data.query, entries.length) } };
  }
  if (call.toolName === callName) {
    const input = callInput.safeParse(call.input);
    if (!input.success || Buffer.byteLength(JSON.stringify(input.data.arguments)) > 32_768) {
      return {
        output: { error: 'Provide a memory tool ID and a valid arguments object.' },
        isError: true,
      };
    }
    return session.invoke(input.data.id, input.data.arguments);
  }
  return undefined;
}

export function memoryCallId(call: RuntimeToolCall) {
  if (call.toolName !== callName) return undefined;
  const parsed = callInput.safeParse(call.input);
  return parsed.success ? parsed.data.id : undefined;
}

export function memoryProgramCall(call: RuntimeToolCall): RuntimeToolCall | undefined {
  return call.toolName === memoryProgramTool.name
    ? { ...call, toolName: mcpProgramTool.name }
    : undefined;
}

export const memoryProgramKey = (id: string) => `agent-tool:${id}`;
