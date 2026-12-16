import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import type { RuntimeToolCall } from './run-progress.js';

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface CatalogOutcome {
  output: unknown;
  isError?: boolean;
  uncertain?: boolean;
}

export interface ToolCatalogSession {
  list(): Promise<readonly CatalogEntry[]>;
  invoke(
    id: string,
    input: Record<string, unknown>,
    options?: { mode: 'program'; signal: AbortSignal },
  ): Promise<CatalogOutcome>;
  close(): Promise<void>;
}

export interface RuntimeToolCatalog {
  forTenant(
    tenantId: string,
    signal?: AbortSignal,
  ): ToolCatalogSession | undefined | Promise<ToolCatalogSession | undefined>;
}

export const catalogSearchName = 'search_mcp_tools';
const invokeName = 'call_mcp_tool';
const MAX_MATCHES = 4;

export const catalogTools: LlmToolSpec[] = [
  {
    name: catalogSearchName,
    description:
      'Find connected MCP tools. Search by task, tool name, or server. Returns the input schemas for the best matches.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1, maxLength: 160 } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: invokeName,
    description:
      'Call an MCP tool by its exact catalog ID and supplied arguments. Use the schema returned by search_mcp_tools.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 160 },
        arguments: { type: 'object', additionalProperties: true },
      },
      required: ['id', 'arguments'],
      additionalProperties: false,
    },
  },
];

function words(text: string) {
  return (
    text
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  );
}

export function findCatalogEntries(
  entries: readonly CatalogEntry[],
  query: string,
  limit = MAX_MATCHES,
) {
  const wanted = [...new Set(words(query))];
  if (wanted.length === 0 || wanted.every((term) => term === 'all')) return entries.slice(0, limit);
  return entries
    .map((entry) => {
      const identifiers = words(entry.id);
      const description = words(entry.description);
      const matches = (token: string, term: string) =>
        token === term || (term.length >= 4 && token.startsWith(term));
      const score = wanted.reduce(
        (total, term) =>
          total +
          (identifiers.some((token) => matches(token, term))
            ? 3
            : description.some((token) => matches(token, term))
              ? 1
              : 0),
        0,
      );
      return { entry, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, limit)
    .map(({ entry }) => entry);
}

function argumentsOf(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
  return undefined;
}

export function mcpToolId(call: RuntimeToolCall): string | undefined {
  const input = argumentsOf(call.input);
  return call.toolName === invokeName && typeof input?.id === 'string' ? input.id : undefined;
}

export async function executeCatalogTool(
  session: ToolCatalogSession,
  call: RuntimeToolCall,
): Promise<CatalogOutcome | undefined> {
  const input = argumentsOf(call.input);
  if (call.toolName === catalogSearchName) {
    const query = typeof input?.query === 'string' ? input.query.trim() : '';
    if (!query || query.length > 160)
      return { output: { error: 'Provide a short search query.' }, isError: true };
    return { output: { matches: findCatalogEntries(await session.list(), query) } };
  }
  if (call.toolName === invokeName) {
    const id = mcpToolId(call);
    const args = argumentsOf(input?.arguments);
    if (!id || id.length > 160 || !args || Buffer.byteLength(JSON.stringify(args)) > 32_768)
      return {
        output: { error: 'Provide a tool ID and a valid arguments object.' },
        isError: true,
      };
    return session.invoke(id, args);
  }
  return undefined;
}
