/** MCP management and local imports expose descriptors, never bearer credentials or process options. */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '#gateway/config.js';
import {
  applyLocalImport,
  localImportSources,
  previewLocalImport,
} from '#gateway/features/local-imports/imports.js';
import { listMcpTools } from '#gateway/features/mcp/client.js';
import {
  connectMcp,
  disconnectMcp,
  listMcpConnections,
  localProcessesAllowed,
  McpConnectionError,
  readMcpConnection,
} from '#gateway/features/mcp/connections.js';
import { completeMcpOAuth, McpOAuthError, startMcpOAuth } from '#gateway/features/mcp/oauth.js';
import { officialPlugins } from '#gateway/features/mcp/official-plugins.js';
import {
  completeMcpOAuthSchema,
  mcpConnectionSchema,
  mcpServerSpec,
  startMcpOAuthSchema,
} from '#gateway/features/mcp/protocol.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};
const local = { 'x-jian-desktop': 'local' } as const;
const pluginId = z.enum(officialPlugins.map(({ id }) => id));
const plugin = z.object({
  id: pluginId,
  name: z.string(),
  category: z.string(),
  description: z.string(),
  tokenLabel: z.string(),
  documentation: z.url(),
});
const serverName = mcpServerSpec.pick({ name: true });
const named = z.object({ name: z.string() });
const servers = z.array(
  named.extend({ transport: z.enum(['http', 'stdio']), officialPlugin: pluginId.optional() }),
);
const source = z.object({ source: z.enum(localImportSources) });
const listSchema = {
  ...local,
  operationId: 'listLocalMcpServers',
  response: { ...errors, 200: servers },
};
const connectSchema = {
  ...local,
  operationId: 'connectLocalMcpServer',
  body: mcpConnectionSchema,
  response: { ...errors, 201: named },
};
const disconnectSchema = {
  ...local,
  operationId: 'disconnectLocalMcpServer',
  params: serverName,
  response: { ...errors, 200: z.object({ removed: z.literal(true) }) },
};
const officialSchema = {
  ...local,
  operationId: 'listLocalOfficialPlugins',
  response: { ...errors, 200: z.array(plugin) },
};
const connectOfficialSchema = {
  ...local,
  operationId: 'connectLocalOfficialPlugin',
  params: z.object({ plugin: pluginId }),
  body: mcpServerSpec.pick({ bearerToken: true, name: true }).required().partial({ name: true }),
  response: { ...errors, 201: named },
};
const officialToolsSchema = {
  ...local,
  operationId: 'listLocalOfficialPluginTools',
  params: serverName.extend({ plugin: pluginId }),
  response: { ...errors, 200: z.array(z.object({ name: z.string(), description: z.string() })) },
};
const previewSchema = {
  ...local,
  operationId: 'previewLocalImport',
  params: source,
  response: {
    ...errors,
    200: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(['mcp', 'skill']),
        name: z.string(),
        issue: z.string().optional(),
      }),
    ),
  },
};
const importSchema = {
  ...local,
  operationId: 'applyLocalImport',
  params: source,
  body: z.object({ ids: z.array(z.string().min(1).max(256)).min(1).max(200) }),
  response: {
    ...errors,
    200: z.object({ imported: z.array(z.string()), skipped: z.array(z.string()) }),
  },
};
const tenantListSchema = {
  ...listSchema,
  'x-jian-desktop': 'gateway',
  operationId: 'listTenantMcpServers',
};
const tenantConnectSchema = {
  ...connectSchema,
  'x-jian-desktop': 'gateway',
  operationId: 'connectTenantMcpServer',
};
const tenantDisconnectSchema = {
  ...disconnectSchema,
  'x-jian-desktop': 'gateway',
  operationId: 'disconnectTenantMcpServer',
};
const capabilitiesSchema = {
  operationId: 'readMcpCapabilities',
  response: {
    ...errors,
    200: z.object({ stdio: z.boolean(), httpAuthenticationRequired: z.boolean() }),
  },
};
const startOAuthSchema = {
  operationId: 'startMcpOAuth',
  body: startMcpOAuthSchema,
  response: { ...errors, 200: z.object({ id: z.uuid(), authorizationUrl: z.url() }) },
};
const completeOAuthSchema = {
  operationId: 'completeMcpOAuth',
  params: z.object({ id: z.uuid() }),
  body: completeMcpOAuthSchema,
  response: { ...errors, 200: named },
};

async function connectionResult<T>(reply: FastifyReply, action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof McpConnectionError) return reply.code(400).send({ error: error.message });
    if (error instanceof McpOAuthError)
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

function requireLocal(request: FastifyRequest, reply: FastifyReply) {
  if (!request.tenantId) {
    reply.code(401).send(httpError.unauthorized);
    return false;
  }
  if (
    config.TENANCY_MODE !== 'local' ||
    request.tenantId !== 'local' ||
    !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.raw.socket.remoteAddress ?? '')
  ) {
    reply.code(404).send(httpError.notFound);
    return false;
  }
  return true;
}
async function listForTenant(tenantId: string) {
  return (await listMcpConnections(tenantId)).map(({ officialPlugin, ...server }) => ({
    ...server,
    ...(officialPlugin ? { officialPlugin: pluginId.parse(officialPlugin) } : {}),
  }));
}
const list: RouteHandler<typeof listSchema> = async (request, reply) => {
  if (requireLocal(request, reply)) return listForTenant('local');
};
const connect: RouteHandler<typeof connectSchema> = async (request, reply) => {
  if (!requireLocal(request, reply)) return;
  return connectionResult(reply, async () => {
    if (!(await connectMcp('local', request.body)))
      return reply
        .code(409)
        .send({ error: 'This name is already used or the connection limit was reached.' });
    return reply.code(201).send({ name: request.body.name });
  });
};
const remove: RouteHandler<typeof disconnectSchema> = async (request, reply) => {
  if (!requireLocal(request, reply)) return;
  if (!(await disconnectMcp('local', request.params.name)))
    return reply.code(404).send(httpError.notFound);
  return { removed: true as const };
};
const official: RouteHandler<typeof officialSchema> = async (request, reply) => {
  if (requireLocal(request, reply)) return officialPlugins.map(({ endpoint: _, ...row }) => row);
};
const connectOfficial: RouteHandler<typeof connectOfficialSchema> = async (request, reply) => {
  if (!requireLocal(request, reply)) return;
  const found = officialPlugins.find(({ id }) => id === request.params.plugin);
  if (!found) return reply.code(404).send(httpError.notFound);
  const name = request.body.name ?? found.id;
  if (
    !(await connectMcp(
      'local',
      { name, url: found.endpoint, bearerToken: request.body.bearerToken },
      found.id,
    ))
  )
    return reply
      .code(409)
      .send({ error: 'This name is already used or the connection limit was reached.' });
  return reply.code(201).send({ name });
};
const tools: RouteHandler<typeof officialToolsSchema> = async (request, reply) => {
  if (!requireLocal(request, reply)) return;
  const server = await readMcpConnection('local', request.params.name);
  if (server?.officialPlugin !== request.params.plugin)
    return reply.code(404).send(httpError.notFound);
  try {
    return (await listMcpTools('local', request.params.name, AbortSignal.timeout(20_000))).map(
      ({ name, description }) => ({ name, description }),
    );
  } catch {
    return reply.code(502).send({ error: 'The MCP server did not provide a tool catalog.' });
  }
};
const preview: RouteHandler<typeof previewSchema> = async (request, reply) => {
  if (requireLocal(request, reply)) return previewLocalImport(request.params.source);
};
const apply: RouteHandler<typeof importSchema> = async (request, reply) => {
  if (requireLocal(request, reply))
    return applyLocalImport('local', request.params.source, request.body.ids);
};
const tenantList: RouteHandler<typeof tenantListSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  return listForTenant(request.tenantId);
};
const tenantConnect: RouteHandler<typeof tenantConnectSchema> = async (request, reply) => {
  const { tenantId, body } = request;
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  return connectionResult(reply, async () => {
    if (!(await connectMcp(tenantId, body)))
      return reply
        .code(409)
        .send({ error: 'This name is already used or the connection limit was reached.' });
    return reply.code(201).send({ name: body.name });
  });
};
const tenantDisconnect: RouteHandler<typeof tenantDisconnectSchema> = async (request, reply) => {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  if (!(await disconnectMcp(request.tenantId, request.params.name)))
    return reply.code(404).send(httpError.notFound);
  return { removed: true as const };
};
const capabilities: RouteHandler<typeof capabilitiesSchema> = async ({ tenantId }, reply) => {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  return {
    stdio: localProcessesAllowed(tenantId),
    httpAuthenticationRequired: config.TENANCY_MODE === 'cloud',
  };
};
const startOAuth: RouteHandler<typeof startOAuthSchema> = async ({ tenantId, body }, reply) => {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  reply.header('Cache-Control', 'no-store');
  return connectionResult(reply, () => startMcpOAuth(tenantId, body));
};
const completeOAuth: RouteHandler<typeof completeOAuthSchema> = async (
  { tenantId, params, body },
  reply,
) => {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  reply.header('Cache-Control', 'no-store');
  return connectionResult(reply, () => completeMcpOAuth({ tenantId, id: params.id }, body));
};
export const mcpEndpoints = {
  list: { schema: listSchema, handler: list },
  connect: { schema: connectSchema, handler: connect },
  disconnect: { schema: disconnectSchema, handler: remove },
  official: { schema: officialSchema, handler: official },
  connectOfficial: { schema: connectOfficialSchema, handler: connectOfficial },
  tools: { schema: officialToolsSchema, handler: tools },
  preview: { schema: previewSchema, handler: preview },
  apply: { schema: importSchema, handler: apply },
  tenantList: { schema: tenantListSchema, handler: tenantList },
  tenantConnect: { schema: tenantConnectSchema, handler: tenantConnect },
  tenantDisconnect: { schema: tenantDisconnectSchema, handler: tenantDisconnect },
  capabilities: { schema: capabilitiesSchema, handler: capabilities },
  startOAuth: { schema: startOAuthSchema, handler: startOAuth },
  completeOAuth: { schema: completeOAuthSchema, handler: completeOAuth },
};
