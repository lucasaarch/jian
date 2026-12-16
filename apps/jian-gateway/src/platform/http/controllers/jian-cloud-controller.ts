import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';
import {
  cloudConnection,
  cloudLinkStart,
  cloudLinkStatus,
  cloudPages,
  cloudPlugin,
  cloudRepositories,
  cloudStart,
  cloudStatus,
  type JianCloud,
  JianCloudError,
} from '#gateway/platform/plugins/jian-cloud.js';

const params = z.object({ plugin: cloudPlugin });
const scoped = params.extend({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
});
const schema = {
  security: [{ bearerAuth: [] }],
  tags: ['Jian Cloud'],
  'x-jian-desktop': 'gateway',
} as const;
const errors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
  429: errorResponseSchema,
  502: errorResponseSchema,
  503: errorResponseSchema,
};

async function cloudResponse<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (tenantId: string) => Promise<T>,
  status: 200 | 201 | 204 = 200,
) {
  if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    const result = await run(request.tenantId);
    return reply.code(status).send(status === 204 ? null : result);
  } catch (error) {
    if (!(error instanceof JianCloudError)) throw error;
    return reply.code(error.status).send({ error: error.message });
  }
}

export class JianCloudController implements HttpController {
  constructor(private readonly dependencies: { jianCloud: JianCloud }) {}

  register(app: FastifyInstance) {
    const cloud = this.dependencies.jianCloud;
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    const prefix = '/v1/cloud/plugins';
    const connections = z.array(cloudConnection);
    const account = '/v1/cloud/account';
    routes.get(
      account,
      {
        schema: {
          ...schema,
          operationId: 'getJianCloudAccount',
          summary: 'Read the account linked to this gateway',
          response: { 200: cloudLinkStatus, ...errors },
        },
      },
      async (request, reply) => cloudResponse(request, reply, (tenant) => cloud.linkStatus(tenant)),
    );
    routes.post(
      account,
      {
        schema: {
          ...schema,
          operationId: 'startJianCloudAccountLink',
          summary: 'Start signing in to Jian Cloud with GitHub',
          response: { 201: cloudLinkStart, ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(request, reply, (tenant) => cloud.startLink(tenant), 201),
    );
    routes.delete(
      account,
      {
        schema: {
          ...schema,
          operationId: 'unlinkJianCloudAccount',
          summary: 'Revoke this gateway’s link to the Jian Cloud account',
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(request, reply, (tenant) => cloud.disconnect(tenant), 204),
    );
    const selection = z.object({ installationId: z.string().regex(/^[1-9][0-9]{0,19}$/) });
    routes.post(
      `${prefix}/:plugin/flows`,
      {
        schema: {
          ...schema,
          operationId: 'startJianCloudPluginFlow',
          summary: 'Start a Jian Cloud OAuth connection',
          params,
          response: { 201: cloudStart, ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(
          request,
          reply,
          (tenant) =>
            cloud.request(tenant, request.params.plugin, '/flows', cloudStart, { method: 'POST' }),
          201,
        ),
    );
    routes.get(
      `${prefix}/:plugin/flows/:id`,
      {
        schema: {
          ...schema,
          operationId: 'getJianCloudPluginFlow',
          summary: 'Read a Jian Cloud OAuth flow',
          params: scoped,
          response: { 200: cloudStatus, ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(request, reply, (tenant) =>
          cloud.request(tenant, request.params.plugin, `/flows/${request.params.id}`, cloudStatus),
        ),
    );
    routes.post(
      `${prefix}/:plugin/flows/:id/complete`,
      {
        schema: {
          ...schema,
          operationId: 'completeJianCloudPluginFlow',
          summary: 'Confirm a Jian Cloud OAuth connection',
          params: scoped,
          body: selection.partial().strict(),
          response: { 200: cloudConnection, ...errors },
        },
      },
      async (request, reply) => {
        const { plugin, id } = request.params;
        const selected = selection.safeParse(request.body);
        if (plugin === 'github' ? !selected.success : Boolean(request.body.installationId))
          return reply.code(400).send(httpError.invalidRequest);
        return cloudResponse(request, reply, (tenant) =>
          cloud.request(tenant, plugin, `/flows/${id}/complete`, cloudConnection, {
            method: 'POST',
            body: plugin === 'github' && selected.success ? selected.data : undefined,
          }),
        );
      },
    );
    routes.get(
      `${prefix}/:plugin/connections`,
      {
        schema: {
          ...schema,
          operationId: 'listJianCloudPluginConnections',
          summary: 'List the tenant’s linked accounts',
          params,
          response: { 200: connections, ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(request, reply, (tenant) =>
          cloud.request(tenant, request.params.plugin, '/connections', connections),
        ),
    );
    routes.delete(
      `${prefix}/:plugin/connections/:id`,
      {
        schema: {
          ...schema,
          operationId: 'disconnectJianCloudPlugin',
          summary: 'Unlink a Jian Cloud account from this tenant',
          params: scoped,
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(
          request,
          reply,
          (tenant) =>
            cloud.request(
              tenant,
              request.params.plugin,
              `/connections/${request.params.id}`,
              z.undefined(),
              { method: 'DELETE' },
            ),
          204,
        ),
    );
    routes.get(
      `${prefix}/github/connections/:id/repositories`,
      {
        schema: {
          ...schema,
          operationId: 'listJianCloudGitHubRepositories',
          summary: 'List repositories for a linked GitHub installation',
          params: scoped.pick({ id: true }),
          querystring: z.object({ page: z.coerce.number().int().min(1).max(100).default(1) }),
          response: { 200: cloudRepositories, ...errors },
        },
      },
      async (request, reply) =>
        cloudResponse(request, reply, (tenant) =>
          cloud.request(
            tenant,
            'github',
            `/connections/${request.params.id}/repositories`,
            cloudRepositories,
            {
              query: { page: String(request.query.page) },
            },
          ),
        ),
    );
    routes.get(
      `${prefix}/notion/connections/:id/pages`,
      {
        schema: {
          ...schema,
          operationId: 'listJianCloudNotionPages',
          summary: 'Search pages shared with a linked Notion integration',
          params: scoped.pick({ id: true }),
          querystring: z.object({
            query: z.string().max(200).optional(),
            cursor: z.string().min(1).max(2048).optional(),
            pageSize: z.coerce.number().int().min(1).max(100).default(20),
          }),
          response: { 200: cloudPages, ...errors },
        },
      },
      async (request, reply) => {
        const { query, cursor, pageSize } = request.query;
        return cloudResponse(request, reply, (tenant) =>
          cloud.request(tenant, 'notion', `/connections/${request.params.id}/pages`, cloudPages, {
            query: {
              ...(query === undefined ? {} : { query }),
              ...(cursor ? { cursor } : {}),
              pageSize: String(pageSize),
            },
          }),
        );
      },
    );
  }
}
