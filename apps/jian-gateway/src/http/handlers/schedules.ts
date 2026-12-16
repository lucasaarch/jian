/** Desktop schedule routes. Durable recurrence and run admission live in the feature. */
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import {
  ScheduleLimitError,
  ScheduleNotFoundError,
  ScheduleValidationError,
  scheduleCreateSchema,
  schedulePatchSchema,
  scheduleResponseSchema,
  scheduleRunResponseSchema,
} from '#gateway/features/schedules/protocol.js';
import {
  createSchedule,
  deleteSchedule,
  getSchedule,
  listSchedules,
  runScheduleNow,
  scheduleHistory,
  updateSchedule,
} from '#gateway/features/schedules/schedules.js';
import type { RouteHandler } from '#gateway/http/contracts.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/http/contracts.js';

const agent = z.object({ agentId: z.uuid() });
const schedule = agent.extend({ scheduleId: z.uuid() });
const errors = { ...tenantRouteErrorResponses, 404: errorResponseSchema, 409: errorResponseSchema };
const list = {
  operationId: 'listSchedules',
  params: agent,
  response: { ...errors, 200: z.array(scheduleResponseSchema) },
};
const create = {
  operationId: 'createSchedule',
  params: agent,
  body: scheduleCreateSchema,
  response: { ...errors, 201: scheduleResponseSchema },
};
const get = {
  operationId: 'getSchedule',
  params: schedule,
  response: { ...errors, 200: scheduleResponseSchema },
};
const update = {
  operationId: 'updateSchedule',
  params: schedule,
  body: schedulePatchSchema,
  response: { ...errors, 200: scheduleResponseSchema },
};
const remove = {
  operationId: 'deleteSchedule',
  params: schedule,
  response: { ...errors, 204: z.null() },
};
const history = {
  operationId: 'readScheduleHistory',
  params: schedule,
  querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }),
  response: { ...errors, 200: z.strictObject({ runs: z.array(scheduleRunResponseSchema) }) },
};
const run = {
  operationId: 'runScheduleNow',
  params: schedule,
  response: { ...errors, 202: scheduleRunResponseSchema },
};

async function respond<T>(
  reply: FastifyReply,
  tenantId: string | null | undefined,
  operation: (tenantId: string) => Promise<T>,
) {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    return await operation(tenantId);
  } catch (error) {
    if (error instanceof ScheduleNotFoundError) return reply.code(404).send(httpError.notFound);
    if (error instanceof ScheduleValidationError)
      return reply.code(400).send({ error: error.message });
    if (error instanceof ScheduleLimitError) return reply.code(409).send({ error: error.message });
    if (error instanceof TurnError && [400, 404, 409].includes(error.status))
      return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

const listHandler: RouteHandler<typeof list> = (req, reply) =>
  respond(reply, req.tenantId, (tenantId) => listSchedules({ ...req.params, tenantId }));
const createHandler: RouteHandler<typeof create> = (req, reply) =>
  respond(reply, req.tenantId, async (tenantId) =>
    reply.code(201).send(await createSchedule({ ...req.params, tenantId }, req.body)),
  );
const getHandler: RouteHandler<typeof get> = (req, reply) =>
  respond(reply, req.tenantId, (tenantId) => getSchedule({ ...req.params, tenantId }));
const updateHandler: RouteHandler<typeof update> = (req, reply) =>
  respond(reply, req.tenantId, (tenantId) => updateSchedule({ ...req.params, tenantId }, req.body));
const removeHandler: RouteHandler<typeof remove> = (req, reply) =>
  respond(reply, req.tenantId, async (tenantId) => {
    await deleteSchedule({ ...req.params, tenantId });
    return reply.code(204).send(null);
  });
const historyHandler: RouteHandler<typeof history> = (req, reply) =>
  respond(reply, req.tenantId, async (tenantId) => ({
    runs: await scheduleHistory({ ...req.params, tenantId }, req.query.limit),
  }));
const runHandler: RouteHandler<typeof run> = (req, reply) =>
  respond(reply, req.tenantId, async (tenantId) =>
    reply.code(202).send(await runScheduleNow({ ...req.params, tenantId })),
  );

export const scheduleEndpoints = {
  list: { schema: list, handler: listHandler },
  create: { schema: create, handler: createHandler },
  get: { schema: get, handler: getHandler },
  update: { schema: update, handler: updateHandler },
  remove: { schema: remove, handler: removeHandler },
  history: { schema: history, handler: historyHandler },
  run: { schema: run, handler: runHandler },
};
