/**
 * Open MCP sessions for catalog discovery and invocation. A session belongs to
 * one operation, has a shared 20-second deadline, and closes on either outcome.
 * HTTP credentials stay on the configured endpoint, and Cloud requests pin a
 * public address. STDIO is available only for authenticated local connections.
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { config } from '#gateway/config.js';
import type { ConversationSource } from '#gateway/features/conversations/protocol.js';
import { providerFetch } from '#gateway/features/providers/transport.js';
import { readMcpConnection } from './connections.js';
import type { McpConnection } from './protocol.js';

type CatalogTool = { id: string; name: string; description: string; inputSchema: unknown };

function secrets(connection: McpConnection) {
  if ('url' in connection) return connection.bearerToken ? [connection.bearerToken] : [];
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

async function withClient<T>(
  server: McpConnection,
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
            ...(server.bearerToken && {
              headers: { authorization: `Bearer ${server.bearerToken}` },
            }),
            fetch: (input, init) => {
              if (
                new URL(input instanceof Request ? input.url : String(input)).href !==
                new URL(server.url).href
              )
                throw new Error('MCP transport changed endpoints.');
              const timeout =
                init?.method === 'DELETE'
                  ? AbortSignal.timeout(1000)
                  : AbortSignal.any([bound, ...(init?.signal ? [init.signal] : [])]);
              return providerFetch(
                input,
                { ...init, redirect: 'error', signal: timeout },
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
  for (let page = 0; page < 8; page++) {
    const result = await client.listTools({
      params: cursor ? { cursor } : undefined,
      options: { signal },
    });
    for (const tool of result.tools) {
      if (
        !tool.name ||
        tool.name.length > 120 ||
        redact(tool.name, tokens) !== tool.name ||
        (server.tools && !server.tools.includes(tool.name))
      )
        continue;
      const schema = redact(JSON.stringify(tool.inputSchema ?? {}), tokens);
      if (Buffer.byteLength(schema) > 4000) continue;
      tools.push({
        id: `${server.name}:${tool.name}`,
        name: tool.name,
        description: redact(tool.description ?? '', tokens).slice(0, 320),
        inputSchema: JSON.parse(schema),
      });
      if (tools.length >= 256) return tools;
    }
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return tools;
}

export async function listMcpTools(tenantId: string, name: string, signal: AbortSignal) {
  const server = await readMcpConnection(tenantId, name);
  return server
    ? withClient(server, signal, (client, bound) => catalog(client, server, bound))
    : [];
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
  return withClient(server, signal, async (client, bound) => {
    const tool = (await catalog(client, server, bound)).find((item) => item.id === id);
    if (!tool) return { error: 'This MCP tool is not available.' };
    const result = await client.callTool({
      name: tool.name,
      arguments: args,
      options: { signal: bound },
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const raw =
      result.structuredContent ??
      content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n');
    const serialized = redact(JSON.stringify(raw ?? null), secrets(server));
    if (result.isError)
      return { error: 'The MCP server returned an error.', details: serialized.slice(0, 8000) };
    if (Buffer.byteLength(serialized) > 32_000)
      return { preview: serialized.slice(0, 16_000), truncated: true };
    return { data: JSON.parse(serialized) };
  });
}
