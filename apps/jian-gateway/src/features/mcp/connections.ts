/** Store tenant MCP connections with encrypted credentials and gate process access by installation mode. */
import { and, count, eq } from 'drizzle-orm';
import { config } from '#gateway/config.js';
import { credentials } from '#gateway/credentials.js';
import { db, type JianTransaction } from '#gateway/database/default.js';
import { lockTenantForProviderWrites } from '#gateway/features/providers/accounts.js';
import { ensureTenantRow } from '#gateway/features/tenants.js';
import { mcpConnections, mcpOAuthSessions } from '#gateway/schema.js';
import { readMcpOAuthToken } from './oauth.js';
import { type StoredMcpConnection, storedMcpConnection } from './protocol.js';

const scopeFor = (tenantId: string, name: string) => `mcp:${tenantId}:${name}`;
export const localProcessesAllowed = (tenantId: string) =>
  config.TENANCY_MODE === 'local' &&
  tenantId === 'local' &&
  Boolean(config.JIAN_LOCAL_ACCESS_TOKEN);

export class McpConnectionError extends Error {}

function validateTransport(tenantId: string, server: StoredMcpConnection) {
  if ('command' in server) {
    if (!localProcessesAllowed(tenantId))
      throw new McpConnectionError(
        'STDIO is available on authenticated local and self-hosted Gateways.',
      );
    return;
  }
  const { protocol } = new URL(server.url);
  if (config.TENANCY_MODE === 'cloud') {
    if (protocol !== 'https:') throw new McpConnectionError('Cloud MCP servers require HTTPS.');
    if (!('oauthId' in server || server.headers || server.bearerToken))
      throw new McpConnectionError(
        'Connect this Cloud MCP server using OAuth or credential headers.',
      );
  }
  if (
    server.bearerToken &&
    Object.keys(server.headers ?? {}).some((name) => name.toLowerCase() === 'authorization')
  )
    throw new McpConnectionError('Use only one Authorization credential.');
}

export async function listMcpConnections(tenantId: string) {
  const rows = await db
    .select({
      name: mcpConnections.name,
      transport: mcpConnections.transport,
      officialPlugin: mcpConnections.officialPlugin,
    })
    .from(mcpConnections)
    .where(eq(mcpConnections.tenantId, tenantId))
    .orderBy(mcpConnections.name);
  return localProcessesAllowed(tenantId)
    ? rows
    : rows.filter(({ transport }) => transport === 'http');
}

export async function readMcpConnection(tenantId: string, name: string) {
  const [row] = await db
    .select()
    .from(mcpConnections)
    .where(and(eq(mcpConnections.tenantId, tenantId), eq(mcpConnections.name, name)));
  if (!row) return undefined;
  const server = storedMcpConnection.parse(
    JSON.parse(await credentials.open(scopeFor(tenantId, name), row.options)),
  );
  try {
    validateTransport(tenantId, server);
  } catch (error) {
    if (error instanceof McpConnectionError) return undefined;
    throw error;
  }

  if ('oauthId' in server) {
    const { oauthId, ...http } = server;
    const access = await readMcpOAuthToken({ tenantId, id: oauthId }, http.url);
    if (!access) return undefined;
    return { ...http, oauthId, bearerToken: access, officialPlugin: row.officialPlugin };
  }
  return { ...server, officialPlugin: row.officialPlugin };
}

export async function saveMcpConnection(
  tx: JianTransaction,
  tenantId: string,
  server: StoredMcpConnection,
  officialPlugin?: string,
) {
  validateTransport(tenantId, server);
  const options = await credentials.seal(scopeFor(tenantId, server.name), JSON.stringify(server));
  await ensureTenantRow(tx, tenantId);
  await lockTenantForProviderWrites(tx, tenantId);
  const [total] = await tx
    .select({ value: count() })
    .from(mcpConnections)
    .where(eq(mcpConnections.tenantId, tenantId));
  if ((total?.value ?? 0) >= 32) return false;
  const [row] = await tx
    .insert(mcpConnections)
    .values({
      tenantId,
      name: server.name,
      transport: 'command' in server ? 'stdio' : 'http',
      officialPlugin,
      options,
    })
    .onConflictDoNothing()
    .returning({ name: mcpConnections.name });
  return Boolean(row);
}

export function connectMcp(tenantId: string, server: StoredMcpConnection, officialPlugin?: string) {
  return db.transaction((tx) => saveMcpConnection(tx, tenantId, server, officialPlugin));
}

export async function disconnectMcp(tenantId: string, name: string) {
  return db.transaction(async (tx) => {
    await tx
      .delete(mcpOAuthSessions)
      .where(and(eq(mcpOAuthSessions.tenantId, tenantId), eq(mcpOAuthSessions.name, name)));
    const [row] = await tx
      .delete(mcpConnections)
      .where(and(eq(mcpConnections.tenantId, tenantId), eq(mcpConnections.name, name)))
      .returning({ name: mcpConnections.name });
    return Boolean(row);
  });
}
