/** Store authenticated tenant MCP connections without returning transport secrets in list responses. */
import { and, count, eq } from 'drizzle-orm';
import { config } from '#gateway/config.js';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { lockTenantForProviderWrites } from '#gateway/features/providers/accounts.js';
import { ensureTenantRow } from '#gateway/features/tenants.js';
import { mcpConnections } from '#gateway/schema.js';
import { type McpConnection, mcpConnectionSchema } from './protocol.js';

const scopeFor = (tenantId: string, name: string) => `mcp:${tenantId}:${name}`;
export const localProcessesAllowed = (tenantId: string) =>
  config.TENANCY_MODE === 'local' &&
  tenantId === 'local' &&
  Boolean(config.JIAN_LOCAL_ACCESS_TOKEN);

export async function listMcpConnections(tenantId: string) {
  return db
    .select({
      name: mcpConnections.name,
      transport: mcpConnections.transport,
      officialPlugin: mcpConnections.officialPlugin,
    })
    .from(mcpConnections)
    .where(eq(mcpConnections.tenantId, tenantId))
    .orderBy(mcpConnections.name);
}
export async function readMcpConnection(tenantId: string, name: string) {
  const [row] = await db
    .select()
    .from(mcpConnections)
    .where(and(eq(mcpConnections.tenantId, tenantId), eq(mcpConnections.name, name)));
  if (!row) return undefined;
  if (row.transport === 'stdio' && !localProcessesAllowed(tenantId)) return undefined;
  const server = mcpConnectionSchema.parse(
    JSON.parse(await credentials.open(scopeFor(tenantId, name), row.options)),
  );
  return { ...server, officialPlugin: row.officialPlugin };
}
export async function connectMcp(tenantId: string, server: McpConnection, officialPlugin?: string) {
  if ('command' in server && !localProcessesAllowed(tenantId)) return false;
  const options = await credentials.seal(scopeFor(tenantId, server.name), JSON.stringify(server));
  return db.transaction(async (tx) => {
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
  });
}
export async function disconnectMcp(tenantId: string, name: string) {
  const [row] = await db
    .delete(mcpConnections)
    .where(and(eq(mcpConnections.tenantId, tenantId), eq(mcpConnections.name, name)))
    .returning({ name: mcpConnections.name });
  return Boolean(row);
}
