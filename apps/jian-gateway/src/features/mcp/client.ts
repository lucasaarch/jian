/**
 * Open MCP sessions for catalog discovery and invocation. A session belongs to
 * one operation, has a shared 20-second deadline, and closes on either outcome.
 * HTTP credentials stay on the configured endpoint, and Cloud requests pin a
 * public address. STDIO is available on authenticated local and self-hosted Gateways.
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { config } from '#gateway/config.js';
import type { ConversationSource } from '#gateway/features/conversations/protocol.js';
import { providerFetch } from '#gateway/features/providers/transport.js';
import { warn } from '#gateway/logger.js';
import { readMcpConnection } from './connections.js';
import { readMcpOAuthToken } from './oauth.js';
import type { McpConnection } from './protocol.js';

export type CatalogTool = {
  id: string;
  name: string;
  description: string;
  inputSchema: unknown;
};

type McpCallOptions = {
  authorize?: (tool: CatalogTool, input: Record<string, unknown>) => Promise<boolean>;
  executionResult?: boolean;
};

const executionResultLimitBytes = 8_000_000;
const directResultPreviewBytes = 16_000;

function secrets(connection: McpConnection) {
  if ('url' in connection)
    return [
      ...Object.values(connection.headers ?? {}),
      ...(connection.bearerToken ? [connection.bearerToken] : []),
    ];
  return Object.values(stdioEnv(connection)).filter((value) => value.length >= 8);
}
function stdioEnv(connection: Extract<McpConnection, { command: string }>) {
  const inherited = Object.fromEntries(
    (connection.envVars ?? []).flatMap((key) => {
      const value = process.env[key];
      return !/^(?:JIAN_|DATABASE_|CLOUD_|ELECTRON_)/i.test(key) && value !== undefined
        ? [[key, value]]
        : [];
    }),
  );
  return {
    ...inherited,
    ...Object.fromEntries(
      Object.entries(connection.env ?? {}).filter(
        ([key]) => !/^(?:JIAN_|DATABASE_|CLOUD_|ELECTRON_)/i.test(key),
      ),
    ),
  };
}
function redact(value: string, tokens: string[]) {
  return tokens.reduce((text, token) => text.replaceAll(token, '[REDACTED]'), value);
}

function redactJson(value: unknown, tokens: string[]) {
  if (!tokens.length) return JSON.stringify(value);
  return JSON.stringify(value, (_, content: unknown) => {
    if (typeof content === 'string') return redact(content, tokens);
    if (content && typeof content === 'object' && !Array.isArray(content))
      return Object.fromEntries(
        Object.entries(content).map(([key, item]) => [redact(key, tokens), item]),
      );
    return content;
  });
}

type ResolvedConnection = NonNullable<Awaited<ReturnType<typeof readMcpConnection>>>;

function startsSession(body: RequestInit['body']) {
  if (typeof body !== 'string') return false;
  try {
    const { method } = JSON.parse(body);
    return method === 'initialize' || method === 'server/discover';
  } catch {
    return false;
  }
}

async function withClient<T>(
  tenantId: string,
  server: ResolvedConnection,
  signal: AbortSignal,
  run: (client: MCPClient, signal: AbortSignal) => Promise<T>,
) {
  const bound = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const client = await createMCPClient({
    transport:
      'command' in server
        ? new Experimental_StdioMCPTransport({
            command: server.command,
            args: server.args,
            cwd: resolve(homedir(), server.cwd ?? '.'),
            env: stdioEnv(server),
            stderr: 'ignore',
          })
        : {
            type: 'http',
            url: server.url,
            redirect: 'error',
            headers: {
              ...server.headers,
              ...(server.bearerToken ? { authorization: `Bearer ${server.bearerToken}` } : {}),
            },
            fetch: async (input, init) => {
              if (
                new URL(input instanceof Request ? input.url : String(input)).href !==
                new URL(server.url).href
              )
                throw new Error('MCP transport changed endpoints.');
              const timeout =
                init?.method === 'DELETE'
                  ? AbortSignal.timeout(1000)
                  : AbortSignal.any([bound, ...(init?.signal ? [init.signal] : [])]);
              const headers = new Headers(
                init?.headers ?? (input instanceof Request ? input.headers : undefined),
              );
              if ('oauthId' in server && server.bearerToken)
                headers.set('authorization', `Bearer ${server.bearerToken}`);
              const response = await providerFetch(
                input,
                { ...init, headers, redirect: 'error', signal: timeout },
                config.TENANCY_MODE === 'cloud',
              );
              if (
                response.status !== 401 ||
                !('oauthId' in server) ||
                !server.oauthId ||
                !startsSession(init?.body) ||
                !server.bearerToken
              )
                return response;

              // Retry only the session handshake. A tool call is never replayed here.
              const refreshed = await readMcpOAuthToken(
                { tenantId, id: server.oauthId },
                server.url,
                server.bearerToken,
              ).catch(() => undefined);
              if (!refreshed || refreshed === server.bearerToken) return response;
              await response.body?.cancel().catch(() => {});
              server.bearerToken = refreshed;
              headers.set('authorization', `Bearer ${refreshed}`);
              return providerFetch(
                input,
                { ...init, headers, redirect: 'error', signal: timeout },
                config.TENANCY_MODE === 'cloud',
              );
            },
          },
    name: 'Jian Gateway',
    initializationOptions: { signal: bound },
    maxRetries: 0,
    onUncaughtError: () => {},
  });
  try {
    return await run(client, bound);
  } finally {
    await client.close().catch(() => {});
  }
}

async function catalog(client: MCPClient, server: McpConnection, signal: AbortSignal) {
  const tools: CatalogTool[] = [];
  const tokens = secrets(server);
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const result = await client.listTools({
      params: cursor ? { cursor } : undefined,
      options: { signal },
    });
    for (const tool of result.tools) {
      if (
        !tool.name ||
        redact(tool.name, tokens) !== tool.name ||
        (server.tools && !server.tools.includes(tool.name))
      )
        continue;
      const schema = redactJson(tool.inputSchema ?? {}, tokens);
      tools.push({
        id: `${server.name}:${tool.name}`,
        name: tool.name,
        description: redact(tool.description ?? '', tokens),
        inputSchema: JSON.parse(schema),
      });
    }
    if (!result.nextCursor) break;
    if (seenCursors.has(result.nextCursor)) {
      throw new Error(`MCP server ${server.name} repeated a tool-catalog cursor.`);
    }
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  return tools;
}

export async function listMcpTools(tenantId: string, name: string, signal: AbortSignal) {
  const server = await readMcpConnection(tenantId, name);
  return server
    ? withClient(tenantId, server, signal, (client, bound) => catalog(client, server, bound))
    : [];
}

export async function describeMcpTool(tenantId: string, id: string, signal: AbortSignal) {
  const separator = id.indexOf(':');
  const serverName = separator > 0 ? id.slice(0, separator) : '';
  const server = await readMcpConnection(tenantId, serverName);
  if (!server) return undefined;
  return withClient(tenantId, server, signal, async (client, bound) =>
    (await catalog(client, server, bound)).find((tool) => tool.id === id),
  );
}

/**
 * Resolve the exact advertised tool ID again before invocation. The connection
 * or its allowlist may have changed since discovery. Results and tool schemas
 * are redacted and bounded before they are exposed to the model or chat history.
 */
export async function invokeMcpTool(
  tenantId: string,
  signal: AbortSignal,
  sources: ConversationSource | undefined,
  id: string,
  args: Record<string, unknown>,
  options: McpCallOptions = {},
) {
  const separator = id.indexOf(':');
  const serverName = separator > 0 ? id.slice(0, separator) : '';
  const server = await readMcpConnection(tenantId, serverName);
  if (!server) return { error: 'The MCP server is unavailable.' };
  if (server.officialPlugin === 'github' && sources?.kind === 'repositories') {
    const repository =
      typeof args.owner === 'string' && typeof args.repo === 'string'
        ? `${args.owner}/${args.repo}`
        : undefined;
    if (
      repository &&
      !sources.repositories.some((entry) => entry.toLowerCase() === repository.toLowerCase())
    )
      return { error: 'The repository is outside the selected sources.' };
  }
  return withClient(tenantId, server, signal, async (client, bound) => {
    const tool = (await catalog(client, server, bound)).find((item) => item.id === id);
    if (!tool) return { error: 'This MCP tool is not available.' };
    if (options.authorize && !(await options.authorize(tool, args)))
      return { error: 'GuardRail rejected this MCP action. The tool was not called.' };

    const result = await client.callTool({
      name: tool.name,
      arguments: args,
      options: { signal: bound },
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const raw =
      result.structuredContent ??
      content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n');
    const serialized = redactJson(raw ?? null, secrets(server));
    const resultBytes = Buffer.byteLength(serialized);
    if (result.isError) {
      warn('MCP server returned a tool error', {
        serverName: server.name,
        toolName: tool.name,
        resultBytes,
      });
      if (options.executionResult && resultBytes > executionResultLimitBytes)
        return {
          error: 'The MCP server returned an error whose details exceed the code-result limit.',
          detailsBytes: resultBytes,
          truncated: true,
        };
      return {
        error: 'The MCP server returned an error.',
        details: options.executionResult
          ? serialized
          : serialized.slice(0, directResultPreviewBytes),
        ...(resultBytes > directResultPreviewBytes
          ? { detailsBytes: resultBytes, truncated: true }
          : {}),
      };
    }
    if (options.executionResult && resultBytes > executionResultLimitBytes)
      return {
        error:
          'The MCP action completed, but its result exceeds the 8 MB code-execution limit. Narrow the query before retrying.',
        resultBytes,
        operationCompleted: true,
      };
    if (!options.executionResult && resultBytes > 32_000)
      return {
        preview: serialized.slice(0, directResultPreviewBytes),
        resultBytes,
        truncated: true,
      };
    return { data: JSON.parse(serialized) };
  });
}
