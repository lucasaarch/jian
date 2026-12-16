import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type LocalImports, localImportSources } from '#gateway/core/imports/local-imports.js';
import { officialPlugins } from '#gateway/core/plugins/official-plugins.js';
import { LOCAL_TENANT_ID } from '#gateway/core/tenancy/tenant.js';
import { mcpServerSpec } from '#gateway/platform/config/mcp-config.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';
import type { JianCloud } from '#gateway/platform/plugins/jian-cloud.js';
import type { McpCatalog } from '#gateway/platform/runtime/mcp-catalog.js';

const sourceParams = z.object({ source: z.enum(localImportSources) });
const selectable = z.object({
  id: z.string(),
  kind: z.enum(['mcp', 'skill']),
  name: z.string(),
  issue: z.string().optional(),
});
const responses = { ...tenantRouteErrorResponses, 404: errorResponseSchema };
const officialPluginId = z.enum(officialPlugins.map(({ id }) => id));
const officialPluginSchema = z.object({
  id: officialPluginId,
  name: z.string(),
  category: z.string(),
  description: z.string(),
  tokenLabel: z.string(),
  documentation: z.url(),
});
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function localRequestError(request: FastifyRequest) {
  if (request.tenantId !== LOCAL_TENANT_ID)
    return { status: 401, body: httpError.unauthorized } as const;
  if (!loopback.has(request.raw.socket.remoteAddress ?? ''))
    return { status: 404, body: httpError.notFound } as const;
}

export class LocalImportsController implements HttpController {
  constructor({
    localImports,
    jianCloud,
    tenancyMode,
    toolCatalog,
  }: {
    localImports: LocalImports;
    jianCloud: JianCloud;
    tenancyMode: 'local' | 'cloud';
    toolCatalog: Pick<McpCatalog, 'listOfficialTools' | 'githubRepositories'>;
  }) {
    this.imports = localImports;
    this.cloud = jianCloud;
    this.mode = tenancyMode;
    this.catalog = toolCatalog;
  }

  private readonly cloud: JianCloud;
  private readonly catalog: Pick<McpCatalog, 'listOfficialTools' | 'githubRepositories'>;
  private readonly imports: LocalImports;
  private readonly mode: 'local' | 'cloud';

  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      '/v1/projects/github/repositories',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Projects'],
          'x-jian-desktop': 'gateway',
          operationId: 'listProjectRepositories',
          summary: 'List repositories accessible to the configured GitHub plugin',
          querystring: z.object({ page: z.coerce.number().int().min(1).max(100).default(1) }),
          response: {
            200: z.object({
              connected: z.boolean(),
              incomplete: z.boolean(),
              hasMore: z.boolean(),
              repositories: z.array(z.object({ name: z.string(), private: z.boolean() })),
            }),
            ...responses,
          },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const [local, cloud] = await Promise.all([
          this.catalog.githubRepositories(request.tenantId, request.query.page),
          this.cloud.githubRepositories(request.tenantId, request.query.page),
        ]);
        const repositories = new Map(
          [...local.repositories, ...cloud.repositories].map((repo) => [
            repo.name.toLowerCase(),
            repo,
          ]),
        );
        return {
          connected: local.connected || cloud.connected,
          incomplete: local.incomplete || cloud.incomplete,
          hasMore: local.hasMore || cloud.hasMore,
          repositories: [...repositories.values()].sort((a, b) => a.name.localeCompare(b.name)),
        };
      },
    );
    if (this.mode !== 'local') return;
    routes.get(
      '/v1/local/imports/:source',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Local Imports'],
          'x-jian-desktop': 'local',
          operationId: 'previewLocalImport',
          summary: 'Preview MCP servers and skills from a local installation',
          params: sourceParams,
          response: { 200: z.array(selectable), ...responses },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        return this.imports.preview(request.params.source);
      },
    );
    routes.post(
      '/v1/local/imports/:source',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Local Imports'],
          'x-jian-desktop': 'local',
          operationId: 'applyLocalImport',
          summary: 'Copy selected MCP servers and skills into Jian',
          params: sourceParams,
          body: z.object({ ids: z.array(z.string().min(1).max(256)).min(1).max(200) }),
          response: {
            200: z.object({ imported: z.array(z.string()), skipped: z.array(z.string()) }),
            ...responses,
          },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        return this.imports.apply(LOCAL_TENANT_ID, request.params.source, request.body.ids);
      },
    );
    routes.get(
      '/v1/local/plugins',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Plugins'],
          'x-jian-desktop': 'local',
          operationId: 'listLocalOfficialPlugins',
          summary: 'List supported first-party connectors',
          response: { 200: z.array(officialPluginSchema), ...responses },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        return officialPlugins.map(({ endpoint: _endpoint, ...plugin }) => plugin);
      },
    );
    routes.post(
      '/v1/local/plugins/:plugin',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Plugins'],
          'x-jian-desktop': 'local',
          operationId: 'connectLocalOfficialPlugin',
          summary: 'Configure a first-party MCP connector',
          params: z.object({ plugin: officialPluginId }),
          body: mcpServerSpec
            .pick({ bearerToken: true, name: true })
            .required()
            .partial({ name: true }),
          response: { 201: z.object({ name: z.string() }), 409: errorResponseSchema, ...responses },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        const name = request.body.name ?? request.params.plugin;
        if (
          !(await this.imports.connectOfficialPlugin(
            LOCAL_TENANT_ID,
            request.params.plugin,
            request.body.bearerToken,
            name,
          ))
        ) {
          return reply.code(409).send({ error: 'An account with this name already exists.' });
        }
        return reply.code(201).send({ name });
      },
    );
    routes.get(
      '/v1/local/mcp/servers',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['MCP'],
          'x-jian-desktop': 'local',
          operationId: 'listLocalMcpServers',
          summary: 'List registered MCP servers without connection credentials',
          response: {
            200: z.array(
              z.object({
                name: z.string(),
                transport: z.enum(['http', 'stdio']),
                officialPlugin: officialPluginId.optional(),
              }),
            ),
            ...responses,
          },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        return this.imports.listMcp(LOCAL_TENANT_ID);
      },
    );
    routes.get(
      '/v1/local/plugins/:plugin/accounts/:name/tools',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['Plugins'],
          'x-jian-desktop': 'local',
          operationId: 'listLocalOfficialPluginTools',
          summary: 'List tools from a selected official plugin account without calling them',
          params: mcpServerSpec.pick({ name: true }).extend({ plugin: officialPluginId }),
          response: {
            200: z.array(z.object({ name: z.string(), description: z.string() })),
            ...responses,
          },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        const { plugin, name } = request.params;
        const tools = await this.catalog.listOfficialTools(plugin, name, request.signal);
        if (!tools) return reply.code(404).send(httpError.notFound);
        return tools;
      },
    );
    routes.delete(
      '/v1/local/mcp/servers/:name',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['MCP'],
          'x-jian-desktop': 'local',
          operationId: 'disconnectLocalMcpServer',
          summary: 'Remove a registered MCP server and its saved credential',
          params: mcpServerSpec.pick({ name: true }),
          response: { 200: z.object({ removed: z.literal(true) }), ...responses },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        if (!(await this.imports.disconnectMcp(LOCAL_TENANT_ID, request.params.name))) {
          return reply.code(404).send(httpError.notFound);
        }
        return { removed: true as const };
      },
    );
    routes.post(
      '/v1/local/mcp/servers',
      {
        schema: {
          security: [{ bearerAuth: [] }],
          tags: ['MCP'],
          'x-jian-desktop': 'local',
          operationId: 'connectLocalMcpServer',
          summary: 'Register a Streamable HTTP MCP server in the local gateway',
          body: mcpServerSpec,
          response: { 201: z.object({ name: z.string() }), 409: errorResponseSchema, ...responses },
        },
      },
      async (request, reply) => {
        const denied = localRequestError(request);
        if (denied) return reply.code(denied.status).send(denied.body);
        if (!(await this.imports.connectMcp(LOCAL_TENANT_ID, request.body))) {
          return reply.code(409).send({ error: 'An MCP server with this name already exists.' });
        }
        return reply.code(201).send({ name: request.body.name });
      },
    );
  }
}
