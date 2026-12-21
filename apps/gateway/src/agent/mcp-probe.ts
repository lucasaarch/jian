import type { McpServer, McpStatus } from '@jian/contracts';
import { createSafeFetch } from '../security/outbound.js';
import { connectMcp, MissingMcpValue, type SecretReader, STDIO_START_MS } from './mcp-connect.js';
import { listAllTools } from './mcp-list.js';
import { mcpOauthClient } from './mcp-oauth-client.js';
import type { McpOAuthProviders } from './types.js';

/**
 * Turns the SDK's DCR refusal into the action the owner must take on the MCP form, and a page
 * where JSON was expected (a proxy's 429, an HTML error) into one line instead of the page.
 */
export function clarifyOauthError(message: string): string {
  if (/JSON parsing failed|is not valid JSON|Unexpected token '?</i.test(message)) {
    return /\b429\b|too many requests|rate limit/i.test(message)
      ? 'The server answered with a web page instead of JSON: it is rate limiting this gateway (HTTP 429). Try again later.'
      : 'The server answered with a web page instead of JSON, so it is not an MCP server or is failing. Check its address and try again.';
  }

  if (/OAuth client credentials must be bound/i.test(message)) {
    return 'Enter the issuer URL from the authorization server’s metadata in the OAuth issuer field, then sign in again.';
  }

  if (/does not support dynamic client registration/i.test(message)) {
    return (
      'This auth server does not support dynamic client registration. ' +
      'Create an OAuth App (or GitHub App), set its callback to this gateway MCP OAuth ' +
      'callback, enter the client id (and secret if the app has one) on the MCP server, then try again.'
    );
  }

  return message;
}

/**
 * Connects to one configured server and reports what it answered. This is the owner asking
 * "does this work", so a refusal is a result to show, not an error to raise.
 */
export async function probeMcpServer(
  server: McpServer,
  vault: SecretReader,
  fetcher?: typeof globalThis.fetch,
  oauth?: McpOAuthProviders,
  /** Run on the listed tools while the client is still open, as naming the account does. */
  withTools?: (
    tools: Awaited<ReturnType<Awaited<ReturnType<typeof connectMcp>>['tools']>>,
  ) => Promise<void>,
): Promise<McpStatus> {
  const { name } = server;
  const checkedAt = new Date().toISOString();
  const outbound = fetcher ? undefined : createSafeFetch();

  try {
    const client = await connectMcp({
      server,
      vault,
      fetcher: fetcher ?? (outbound?.fetch as typeof globalThis.fetch),
      // Its command may be starting for the first time; an address answers or it does not.
      signal: AbortSignal.timeout(server.transport === 'stdio' ? STDIO_START_MS : 20_000),
      ...(server.auth === 'oauth'
        ? { authProvider: oauth?.(server.name, mcpOauthClient(server)) }
        : {}),
    });

    try {
      const listed = await listAllTools(client);
      await withTools?.(listed);
      const tools = Object.entries(listed).map(([toolName, definition]) => ({
        name: toolName,
        ...(typeof definition.description === 'string'
          ? { description: definition.description.slice(0, 600) }
          : {}),
      }));

      return { name, reachable: true, tools, checkedAt };
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (error) {
    // The message is what the owner has to act on — a 401 means the credential, a timeout
    // means the address. It never carries a secret, which only ever travels in a header.
    const reason =
      error instanceof MissingMcpValue
        ? error.detail
        : error instanceof Error
          ? clarifyOauthError(error.message)
          : 'The server did not answer';

    return { name, reachable: false, tools: [], error: reason.slice(0, 300), checkedAt };
  } finally {
    await outbound?.close();
  }
}
