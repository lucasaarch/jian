import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  GroupError,
  type Groups,
  groupHistory,
  groupInput,
  groupSchema,
  sendGroupInput,
} from '#gateway/core/communications/groups.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const path = '/v1/groups';
const resource = `${path}/:groupId`;
const base = {
  tags: ['Groups'],
  security: [{ bearerAuth: [] }],
  'x-jian-desktop': 'gateway',
} as const;
const item = { ...base, params: z.object({ groupId: z.uuid() }) };
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema, 409: errorResponseSchema };
async function handle<T>(
  reply: FastifyReply,
  tenant: string | null,
  fn: (tenant: string) => Promise<T>,
) {
  if (!tenant) return reply.code(401).send(httpError.unauthorized);
  try {
    return await fn(tenant);
  } catch (error) {
    if (error instanceof GroupError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}
export class GroupsController implements HttpController {
  private groups: Groups;
  constructor({ groups }: { groups: Groups }) {
    this.groups = groups;
  }
  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    routes.get(
      path,
      {
        schema: {
          ...base,
          operationId: 'listGroups',
          summary: 'List agent groups',
          response: { ...errors, 200: z.object({ groups: z.array(groupSchema) }) },
        },
      },
      (req, res) => handle(res, req.tenantId, async (t) => ({ groups: await this.groups.list(t) })),
    );
    routes.post(
      path,
      {
        schema: {
          ...base,
          operationId: 'createGroup',
          summary: 'Create an agent group',
          body: groupInput,
          response: { ...errors, 200: groupSchema },
        },
      },
      (req, res) => handle(res, req.tenantId, (t) => this.groups.save(t, req.body)),
    );
    routes.get(
      resource,
      {
        schema: {
          ...item,
          operationId: 'getGroup',
          summary: 'Read the latest 500 group messages',
          response: { ...errors, 200: groupHistory },
        },
      },
      (req, res) => handle(res, req.tenantId, (t) => this.groups.read(t, req.params.groupId)),
    );
    routes.patch(
      resource,
      {
        schema: {
          ...item,
          operationId: 'updateGroup',
          summary: 'Rename a group or change its members',
          body: groupInput,
          response: { ...errors, 200: groupSchema },
        },
      },
      (req, res) =>
        handle(res, req.tenantId, (t) => this.groups.save(t, req.body, req.params.groupId)),
    );
    routes.delete(
      resource,
      {
        schema: {
          ...item,
          operationId: 'deleteGroup',
          summary: 'Remove an agent group and its messages',
          response: { ...errors, 204: z.null() },
        },
      },
      (req, res) =>
        handle(res, req.tenantId, async (t) => {
          await this.groups.remove(t, req.params.groupId);
          return res.code(204).send(null);
        }),
    );
    routes.post(
      `${resource}/messages`,
      {
        schema: {
          ...item,
          operationId: 'sendGroupMessage',
          summary: 'Send a message to group members',
          body: sendGroupInput,
          response: { ...errors, 200: groupHistory },
        },
      },
      (req, res) =>
        handle(res, req.tenantId, (t) => this.groups.send(t, req.params.groupId, req.body)),
    );
  }
}
