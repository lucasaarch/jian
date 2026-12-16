import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ScheduleLimitError,
  ScheduleNotFoundError,
  ScheduleValidationError,
  scheduleCreateSchema,
  schedulePatchSchema,
  scheduleResponseSchema,
  scheduleRunResponseSchema,
} from '#gateway/core/schedules/schedule.js';
import { ScheduleConflictError, type Schedules } from '#gateway/core/schedules/service.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import {
  errorResponseSchema,
  httpError,
  tenantRouteErrorResponses,
} from '#gateway/platform/http/schemas/common.js';

const agentParams = z.object({ agentId: z.uuid() });
const scheduleParams = agentParams.extend({ scheduleId: z.uuid() });
const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const runHistoryResponse = z.strictObject({ runs: z.array(scheduleRunResponseSchema) });
const routeErrors = {
  ...tenantRouteErrorResponses,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

export class SchedulesController implements HttpController {
  constructor(private readonly schedules: Schedules) {}

  register(app: FastifyInstance): void {
    const routes = app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>();
    const common = {
      security: [{ bearerAuth: [] }],
      tags: ['Schedules'],
      'x-jian-desktop': 'gateway',
    } as const;

    routes.get(
      '/v1/agents/:agentId/schedules',
      {
        schema: {
          ...common,
          operationId: 'listSchedules',
          summary: 'List schedules for an agent',
          params: agentParams,
          response: { ...routeErrors, 200: z.array(scheduleResponseSchema) },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.schedules.list(request.tenantId, request.params.agentId);
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.post(
      '/v1/agents/:agentId/schedules',
      {
        schema: {
          ...common,
          operationId: 'createSchedule',
          summary: 'Create a schedule',
          params: agentParams,
          body: scheduleCreateSchema,
          response: { ...routeErrors, 201: scheduleResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const schedule = await this.schedules.create(
            request.tenantId,
            request.params.agentId,
            request.body,
            'owner',
          );
          return reply.code(201).send(schedule);
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.get(
      '/v1/agents/:agentId/schedules/:scheduleId',
      {
        schema: {
          ...common,
          operationId: 'getSchedule',
          summary: 'Read a schedule',
          params: scheduleParams,
          response: { ...routeErrors, 200: scheduleResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.schedules.get(
            request.tenantId,
            request.params.agentId,
            request.params.scheduleId,
          );
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.patch(
      '/v1/agents/:agentId/schedules/:scheduleId',
      {
        schema: {
          ...common,
          operationId: 'updateSchedule',
          summary: 'Update a schedule',
          params: scheduleParams,
          body: schedulePatchSchema,
          response: { ...routeErrors, 200: scheduleResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return await this.schedules.update(
            request.tenantId,
            request.params.agentId,
            request.params.scheduleId,
            request.body,
          );
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.delete(
      '/v1/agents/:agentId/schedules/:scheduleId',
      {
        schema: {
          ...common,
          operationId: 'deleteSchedule',
          summary: 'Delete a schedule',
          params: scheduleParams,
          response: { 204: z.null(), ...routeErrors },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          await this.schedules.remove(
            request.tenantId,
            request.params.agentId,
            request.params.scheduleId,
          );
          return reply.code(204).send(null);
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.get(
      '/v1/agents/:agentId/schedules/:scheduleId/history',
      {
        schema: {
          ...common,
          operationId: 'readScheduleHistory',
          summary: 'Read schedule history',
          params: scheduleParams,
          querystring: historyQuery,
          response: { ...routeErrors, 200: runHistoryResponse },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const runs = await this.schedules.history(
            request.tenantId,
            request.params.agentId,
            request.params.scheduleId,
            request.query.limit,
          );
          return { runs };
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );

    routes.post(
      '/v1/agents/:agentId/schedules/:scheduleId/run',
      {
        schema: {
          ...common,
          operationId: 'runScheduleNow',
          summary: 'Queue a schedule to run now',
          params: scheduleParams,
          response: { ...routeErrors, 202: scheduleRunResponseSchema },
        },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const run = await this.schedules.runNow(
            request.tenantId,
            request.params.agentId,
            request.params.scheduleId,
          );
          return reply.code(202).send(run);
        } catch (error) {
          return this.error(reply, error);
        }
      },
    );
  }

  private error(reply: import('fastify').FastifyReply, error: unknown) {
    if (error instanceof ScheduleNotFoundError) return reply.code(404).send(httpError.notFound);
    if (error instanceof ScheduleValidationError)
      return reply.code(400).send({ error: error.message });
    if (error instanceof ScheduleLimitError || error instanceof ScheduleConflictError)
      return reply.code(409).send({ error: error.message });
    throw error;
  }
}
