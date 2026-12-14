import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { z } from 'zod';
import type {
  HttpMcpConnection,
  McpConnection,
  StdioMcpConnection,
} from '../../core/imports/local-imports.js';
import { repositoryName } from '../../core/llm/chat-sources.js';
import { type OfficialPluginId, officialPlugins } from '../../core/plugins/official-plugins.js';
import type { Logger } from '../../core/ports/index.js';
import type {
  CatalogEntry,
  RuntimeToolCatalog,
  ToolCatalogSession,
} from '../../core/runtime/tool-catalog.js';
import { LOCAL_TENANT_ID } from '../../core/tenancy/tenant.js';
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

function httpTransport(server: HttpMcpConnection, signal?: AbortSignal) {
  const endpoint = new URL(server.url).href;
  const transportFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href !== endpoint) throw new Error('MCP transport requested an unconfigured endpoint.');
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
  return {
    type: 'http' as const,
    url: endpoint,
    redirect: 'error' as const,
    fetch: transportFetch,
    ...(server.bearerToken ? { headers: { authorization: `Bearer ${server.bearerToken}` } } : {}),
  };
}

function stdioEnvironment({ env, envVars }: StdioMcpConnection) {
  const inherited = (envVars ?? []).flatMap((name) => {
    // A source config can ask for host variables, but gateway credentials belong to Jian.
    if (/^(?:JIAN_|DATABASE_|CLOUD_|ELECTRON_)/i.test(name)) return [];
    const value = process.env[name];
    return typeof value === 'string' ? [[name, value] as const] : [];
  });
  return { ...Object.fromEntries(inherited), ...env };
}

export class McpCatalog implements RuntimeToolCatalog {
  constructor(
    private readonly connections: {
      listConnections(tenantId: string, account?: string): Promise<McpConnection[]>;
    },
    private readonly logger: Logger,
    private readonly tenancyMode: 'local' | 'cloud',
  ) {}

  async forTenant(tenantId: string, signal?: AbortSignal): Promise<ToolCatalogSession | undefined> {
    const allowStdio = this.tenancyMode === 'local' && tenantId === LOCAL_TENANT_ID;
    const scope = (await this.connections.listConnections(tenantId)).filter(
      (server) => !('command' in server) || allowStdio,
    );
    if (!scope.length) return undefined;
    return this.openScope(tenantId, scope, signal);
  }

  async githubRepositories(tenantId: string, page: number) {
    const accounts = (await this.connections.listConnections(tenantId)).filter(
      (connection): connection is HttpMcpConnection & { bearerToken: string } =>
        'url' in connection &&
        connection.officialPlugin === 'github' &&
        connection.url === officialPlugins[0].endpoint &&
        Boolean(connection.bearerToken),
    );
    const schema = z.array(z.object({ full_name: repositoryName, private: z.boolean() }));
    const listed = await Promise.allSettled(
      accounts.map(async ({ bearerToken }) => {
        const url = new URL('https://api.github.com/user/repos');
        url.search = new URLSearchParams({
          page: String(page),
          per_page: '100',
          sort: 'full_name',
          affiliation: 'owner,collaborator,organization_member',
        }).toString();
        const response = await boundedFetch(url, {
          redirect: 'error',
          signal: deadline(CONNECT_MS),
          headers: {
            authorization: `Bearer ${bearerToken}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'Jian',
          },
        });
        if (!response.ok) throw new Error('GitHub rejected the repository request.');
        const repositories = schema.parse(await response.json());
        return {
          hasMore: response.headers.get('link')?.includes('rel="next"') ?? false,
          repositories: repositories.map(({ full_name, private: isPrivate }) => ({
            name: full_name,
            private: isPrivate,
          })),
        };
      }),
    );
    const successful = listed.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const unique = new Map(
      successful.flatMap(({ repositories }) =>
        repositories.map((item) => [item.name.toLowerCase(), item] as const),
      ),
    );
    return {
      connected: accounts.length > 0,
      incomplete: successful.length !== accounts.length,
      hasMore: successful.some(({ hasMore }) => hasMore),
      repositories: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async listOfficialTools(
    plugin: OfficialPluginId,
    account: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; description: string }[] | undefined> {
    if (this.tenancyMode !== 'local') return undefined;
    const endpoint = officialPlugins.find(({ id }) => id === plugin)?.endpoint;
    const scope = (await this.connections.listConnections(LOCAL_TENANT_ID, account)).filter(
      (server) =>
        'url' in server &&
        server.name === account &&
        server.officialPlugin === plugin &&
        server.url === endpoint,
    );
    if (!scope.length) return undefined;
    const session = this.openScope(LOCAL_TENANT_ID, scope, signal);
    try {
      return (await session.list()).map(({ name, description }) => ({ name, description }));
    } finally {
      await session.close();
    }
  }

  private openScope(
    tenantId: string,
    scope: McpConnection[],
    signal?: AbortSignal,
  ): ToolCatalogSession {
    const clients: MCPClient[] = [];
    let loaded: Promise<Map<string, CatalogTool>> | undefined;
    const open = async (server: McpConnection) => {
      const bound = deadline(CONNECT_MS, signal);
      const bearerToken = 'url' in server ? server.bearerToken : undefined;
      const tools: CatalogTool[] = [];
      let client: MCPClient | undefined;
      try {
        client = await createMCPClient({
          transport:
            'command' in server
              ? new Experimental_StdioMCPTransport({
                  command: server.command,
                  args: server.args,
                  cwd: resolve(homedir(), server.cwd ?? '.'),
                  env: stdioEnvironment(server),
                  stderr: 'ignore',
                })
              : httpTransport(server, signal),
          name: 'Jian Gateway',
          onUncaughtError: () => {
            this.logger.debug('MCP transport event failed', { tenantId, server: server.name });
          },
          initializationOptions: { signal: bound },
          maxRetries: 0,
        });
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
            const serialized = withoutCredential(JSON.stringify(tool.inputSchema), bearerToken);
            if (Buffer.byteLength(serialized) > MAX_SCHEMA_BYTES) continue;
            const name = withoutCredential(tool.name, bearerToken);
            if (name !== tool.name) continue;
            tools.push({
              entry: {
                id: `${server.name}:${name}`,
                name,
                description: withoutCredential(tool.description ?? '', bearerToken).slice(0, 320),
                inputSchema: JSON.parse(serialized) as Record<string, unknown>,
              },
              client,
              bearerToken,
            });
            if (tools.length >= MAX_CATALOG_ENTRIES) break;
          }
          if (!result.nextCursor || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        }
        clients.push(client);
        return tools;
      } catch {
        await client?.close().catch(() => {});
        if (!signal?.aborted)
          this.logger.warn('MCP catalog unavailable', { tenantId, server: server.name });
        return [];
      }
    };
    const load = () =>
      (loaded ??= Promise.all(scope.map(open)).then((catalogs) => {
        signal?.throwIfAborted();
        return new Map(catalogs.flat().map((tool) => [tool.entry.id, tool]));
      }));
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
        await loaded?.catch(() => {});
        await Promise.allSettled(clients.map((client) => client.close()));
      },
    };
  }
}
