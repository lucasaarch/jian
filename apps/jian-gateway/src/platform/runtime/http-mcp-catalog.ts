import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import type { McpConnection } from '../../core/imports/local-imports.js';
import type { Logger } from '../../core/ports/index.js';
import type {
  CatalogEntry,
  RuntimeToolCatalog,
  ToolCatalogSession,
} from '../../core/runtime/tool-catalog.js';
import { boundedFetch } from '../http-client/bounded-fetch.js';

const CONNECT_MS = 8_000;
const CALL_MS = 15_000;
const MAX_PAGES = 8;
const MAX_CATALOG_ENTRIES = 512;
const MAX_SCHEMA_BYTES = 4_000;
const MAX_RESULT_BYTES = 8_000;
const MAX_PROGRAM_RESULT_BYTES = 256 * 1024;

type CatalogTool = {
  entry: CatalogEntry;
  client: MCPClient;
  bearerToken?: string;
};

function deadline(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

function withoutCredential(serialized: string, token: string | undefined): string {
  return token ? serialized.replaceAll(token, '[REDACTED]') : serialized;
}

function toolResponse(
  result: Awaited<ReturnType<MCPClient['callTool']>>,
  token: string | undefined,
  maxBytes: number,
) {
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .flatMap((item) => (item.type === 'text' && typeof item.text === 'string' ? [item.text] : []))
    .join('\n');
  const value =
    result.structuredContent ??
    (text || (content.length ? 'The MCP tool returned no text or structured data.' : ''));
  const json = withoutCredential(JSON.stringify(value), token);
  const bytes = Buffer.from(json);
  const output =
    bytes.length <= maxBytes
      ? { data: JSON.parse(json) as unknown }
      : { preview: bytes.subarray(0, maxBytes).toString(), truncated: true };
  return { output, isError: result.isError === true };
}

export class HttpMcpCatalog implements RuntimeToolCatalog {
  constructor(
    private readonly connections: { listConnections(tenantId: string): Promise<McpConnection[]> },
    private readonly logger: Logger,
  ) {}

  async forTenant(tenantId: string, signal?: AbortSignal): Promise<ToolCatalogSession | undefined> {
    const scope = await this.connections.listConnections(tenantId);
    if (!scope.length) return undefined;

    const clients: MCPClient[] = [];
    let loaded: Promise<Map<string, CatalogTool>> | undefined;
    const open = async (server: McpConnection) => {
      const bound = deadline(CONNECT_MS, signal);
      const endpoint = new URL(server.url).href;
      const transportFetch: typeof fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.href !== endpoint)
          throw new Error('MCP transport requested an unconfigured endpoint.');
        return boundedFetch(input, {
          ...init,
          redirect: 'error',
          signal:
            init?.method === 'DELETE'
              ? AbortSignal.timeout(1_000)
              : deadline(
                  CALL_MS,
                  init?.signal && signal
                    ? AbortSignal.any([init.signal, signal])
                    : (init?.signal ?? signal),
                ),
        });
      };
      const tools: CatalogTool[] = [];
      try {
        const client = await createMCPClient({
          transport: {
            type: 'http',
            url: endpoint,
            redirect: 'error',
            fetch: transportFetch,
            ...(server.bearerToken
              ? { headers: { authorization: `Bearer ${server.bearerToken}` } }
              : {}),
          },
          name: 'Jian Gateway',
          onUncaughtError: () => {
            this.logger.debug('MCP transport event failed', { tenantId, server: server.name });
          },
          initializationOptions: { signal: bound },
          maxRetries: 0,
        });
        clients.push(client);
        let cursor: string | undefined;
        for (let page = 0; page < MAX_PAGES && tools.length < MAX_CATALOG_ENTRIES; page++) {
          const result = await client.listTools({
            params: cursor ? { cursor } : undefined,
            options: { signal: bound },
          });
          for (const tool of result.tools) {
            if (
              !tool.name ||
              tool.name.length > 120 ||
              (server.tools && !server.tools.includes(tool.name))
            )
              continue;
            const serialized = withoutCredential(
              JSON.stringify(tool.inputSchema),
              server.bearerToken,
            );
            if (Buffer.byteLength(serialized) > MAX_SCHEMA_BYTES) continue;
            const name = withoutCredential(tool.name, server.bearerToken);
            if (name !== tool.name) continue;
            tools.push({
              entry: {
                id: `${server.name}:${name}`,
                name,
                description: withoutCredential(tool.description ?? '', server.bearerToken).slice(
                  0,
                  320,
                ),
                inputSchema: JSON.parse(serialized) as Record<string, unknown>,
              },
              client,
              bearerToken: server.bearerToken,
            });
            if (tools.length >= MAX_CATALOG_ENTRIES) break;
          }
          if (!result.nextCursor || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        }
        return tools;
      } catch {
        signal?.throwIfAborted();
        this.logger.warn('MCP catalog unavailable', { tenantId, server: server.name });
        return [];
      }
    };
    const load = () =>
      (loaded ??= Promise.all(scope.map(open)).then(
        (catalogs) => new Map(catalogs.flat().map((tool) => [tool.entry.id, tool])),
      ));
    return {
      async list() {
        return [...(await load()).values()].map(({ entry }) => entry);
      },
      invoke: async (id, input, options) => {
        const tool = (await load()).get(id);
        if (!tool)
          return {
            output: { error: 'This MCP tool is not available for this turn.' },
            isError: true,
          };
        try {
          const start = performance.now();
          const response = await tool.client.callTool({
            name: tool.entry.name,
            arguments: input,
            options: { signal: deadline(CALL_MS, options?.signal ?? signal) },
          });
          const result = toolResponse(
            response,
            tool.bearerToken,
            options?.mode === 'program' ? MAX_PROGRAM_RESULT_BYTES : MAX_RESULT_BYTES,
          );
          this.logger.debug('MCP call completed', {
            tenantId,
            tool: tool.entry.id,
            durationMs: Math.round(performance.now() - start),
            isError: result.isError,
          });
          return result;
        } catch {
          signal?.throwIfAborted();
          this.logger.warn('MCP tool did not return a result', { tenantId, tool: tool.entry.id });
          return {
            output: {
              error: 'The MCP call outcome is unknown. Verify it before retrying the action.',
            },
            isError: true,
            uncertain: true,
          };
        }
      },
      async close() {
        await Promise.allSettled(clients.map((client) => client.close()));
      },
    };
  }
}
