/** Local and self-hosted device links, and plugin operations scoped to the authenticated account. */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  cloudLinkStatusFor,
  cloudRequest,
  disconnectCloud,
  githubRepositories,
  JianCloudError,
  startCloudLink,
  verifyCloudDelegation,
} from '#gateway/features/cloud/cloud.js';
import {
  cloudConnection,
  cloudLinkStart,
  cloudLinkStatus,
  cloudPages,
  cloudPlugin,
  cloudRepositories,
  cloudStart,
  cloudStatus,
  githubApiOperation,
  githubGraphQLOperation,
} from '#gateway/features/cloud/protocol.js';
import { listMcpGitHubRepositories } from '#gateway/features/mcp/github-repositories.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '../contracts.js';

const params = z.object({ plugin: cloudPlugin });
const scoped = params.extend({ id: z.uuid() });
const id = scoped.pick({ id: true });
const page = z.object({ page: z.coerce.number().int().min(1).max(100).default(1) });
const selection = z.object({ installationId: z.string().regex(/^[1-9][0-9]{0,19}$/) }).strict();
const errors = {
  ...tenantRouteErrorResponses,
  400: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
  429: errorResponseSchema,
  502: errorResponseSchema,
  503: errorResponseSchema,
};
const accountSchema = {
  operationId: 'getJianCloudAccount',
  response: { ...errors, 200: cloudLinkStatus },
};
const linkSchema = {
  operationId: 'startJianCloudAccountLink',
  response: { ...errors, 201: cloudLinkStart },
};
const unlinkSchema = {
  operationId: 'unlinkJianCloudAccount',
  response: { ...errors, 204: z.null() },
};
const startSchema = {
  operationId: 'startJianCloudPluginFlow',
  params,
  response: { ...errors, 201: cloudStart },
};
const flowSchema = {
  operationId: 'getJianCloudPluginFlow',
  params: scoped,
  response: { ...errors, 200: cloudStatus },
};
const completeSchema = {
  operationId: 'completeJianCloudPluginFlow',
  params: scoped,
  body: selection.partial(),
  response: { ...errors, 200: cloudConnection },
};
const listSchema = {
  operationId: 'listJianCloudPluginConnections',
  params,
  response: { ...errors, 200: z.array(cloudConnection) },
};
const disconnectSchema = {
  operationId: 'disconnectJianCloudPlugin',
  params: scoped,
  response: { ...errors, 204: z.null() },
};
const reposSchema = {
  operationId: 'listJianCloudGitHubRepositories',
  params: id,
  querystring: page,
  response: { ...errors, 200: cloudRepositories },
};
const githubOperationSchema = {
  operationId: 'runCloudGitHubOperation',
  params: id,
  body: githubApiOperation,
  response: { ...errors, 200: z.unknown() },
};
const githubGraphQLOperationSchema = {
  operationId: 'runCloudGitHubPullRequestGraphQLOperation',
  params: id,
  body: githubGraphQLOperation,
  response: { ...errors, 200: z.unknown() },
};
const pagesSchema = {
  operationId: 'listJianCloudNotionPages',
  params: id,
  querystring: z.object({
    query: z.string().max(200).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  }),
  response: { ...errors, 200: cloudPages },
};
const projectsSchema = {
  operationId: 'listProjectRepositories',
  summary: 'List repositories accessible to the configured GitHub plugin',
  querystring: page,
  response: {
    ...errors,
    200: z.object({
      connected: z.boolean(),
      incomplete: z.boolean(),
      hasMore: z.boolean(),
      repositories: cloudRepositories.shape.items,
    }),
  },
};

async function withAccount<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (tenant: string, accessToken?: string) => Promise<T>,
  status: 200 | 201 | 204 = 200,
) {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    const accessToken = await verifyCloudDelegation(
      request.tenantId,
      request.headers['x-jian-cloud-access'],
    );
    const result = await run(request.tenantId, accessToken);
    return reply.code(status).send(status === 204 ? null : result);
  } catch (error) {
    if (error instanceof JianCloudError)
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}
const account: RouteHandler<typeof accountSchema> = (request, reply) =>
  withAccount(request, reply, cloudLinkStatusFor);
const startLink: RouteHandler<typeof linkSchema> = (request, reply) =>
  withAccount(request, reply, startCloudLink, 201);
const unlink: RouteHandler<typeof unlinkSchema> = (request, reply) =>
  withAccount(request, reply, disconnectCloud, 204);
const start: RouteHandler<typeof startSchema> = (request, reply) =>
  withAccount(
    request,
    reply,
    (tenant, accessToken) =>
      cloudRequest(tenant, request.params.plugin, '/flows', cloudStart, {
        method: 'POST',
        accessToken,
      }),
    201,
  );
const flow: RouteHandler<typeof flowSchema> = (request, reply) =>
  withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(tenant, request.params.plugin, `/flows/${request.params.id}`, cloudStatus, {
      accessToken,
    }),
  );
const complete: RouteHandler<typeof completeSchema> = async (request, reply) => {
  const { plugin, id } = request.params;
  if ((plugin === 'github') !== Boolean(request.body.installationId))
    return reply.code(400).send(httpError.invalidRequest);
  return withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(tenant, plugin, `/flows/${id}/complete`, cloudConnection, {
      method: 'POST',
      body: plugin === 'github' ? request.body : undefined,
      accessToken,
    }),
  );
};
const list: RouteHandler<typeof listSchema> = (request, reply) =>
  withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(tenant, request.params.plugin, '/connections', z.array(cloudConnection), {
      accessToken,
    }),
  );
const disconnect: RouteHandler<typeof disconnectSchema> = (request, reply) =>
  withAccount(
    request,
    reply,
    (tenant, accessToken) =>
      cloudRequest(
        tenant,
        request.params.plugin,
        `/connections/${request.params.id}`,
        z.undefined(),
        { method: 'DELETE', accessToken },
      ),
    204,
  );
const repos: RouteHandler<typeof reposSchema> = (request, reply) =>
  withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(
      tenant,
      'github',
      `/connections/${request.params.id}/repositories`,
      cloudRepositories,
      {
        query: { page: String(request.query.page) },
        accessToken,
      },
    ),
  );
const pages: RouteHandler<typeof pagesSchema> = (request, reply) =>
  withAccount(request, reply, (tenant, accessToken) => {
    const { query, cursor, pageSize } = request.query;
    return cloudRequest(tenant, 'notion', `/connections/${request.params.id}/pages`, cloudPages, {
      query: {
        pageSize: String(pageSize),
        ...(query === undefined ? {} : { query }),
        ...(cursor ? { cursor } : {}),
      },
      accessToken,
    });
  });
const githubOperation: RouteHandler<typeof githubOperationSchema> = (request, reply) =>
  withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(tenant, 'github', `/connections/${request.params.id}/operations`, z.unknown(), {
      method: 'POST',
      body: request.body,
      accessToken,
    }),
  );
const runGitHubGraphQLOperation: RouteHandler<typeof githubGraphQLOperationSchema> = (
  request,
  reply,
) =>
  withAccount(request, reply, (tenant, accessToken) =>
    cloudRequest(tenant, 'github', `/connections/${request.params.id}/graphql`, z.unknown(), {
      method: 'POST',
      body: request.body,
      accessToken,
    }),
  );
const projects: RouteHandler<typeof projectsSchema> = (request, reply) =>
  withAccount(request, reply, async (tenant, accessToken) => {
    const { page } = request.query;
    const [mcp, cloud] = await Promise.all([
      listMcpGitHubRepositories(tenant, page),
      githubRepositories(tenant, page, accessToken),
    ]);
    const unique = new Map(
      [...mcp.repositories, ...cloud.repositories].map((repo) => [repo.name.toLowerCase(), repo]),
    );
    return {
      connected: mcp.connected || cloud.connected,
      incomplete: mcp.incomplete || cloud.incomplete,
      hasMore: mcp.hasMore || cloud.hasMore,
      repositories: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
  });

export const cloudEndpoints = {
  account: { schema: accountSchema, handler: account },
  link: { schema: linkSchema, handler: startLink },
  unlink: { schema: unlinkSchema, handler: unlink },
  start: { schema: startSchema, handler: start },
  flow: { schema: flowSchema, handler: flow },
  complete: { schema: completeSchema, handler: complete },
  list: { schema: listSchema, handler: list },
  disconnect: { schema: disconnectSchema, handler: disconnect },
  repos: { schema: reposSchema, handler: repos },
  githubOperation: { schema: githubOperationSchema, handler: githubOperation },
  githubGraphQLOperation: {
    schema: githubGraphQLOperationSchema,
    handler: runGitHubGraphQLOperation,
  },
  pages: { schema: pagesSchema, handler: pages },
  projects: { schema: projectsSchema, handler: projects },
};
