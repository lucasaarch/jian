import { z } from 'zod';
import type { RuntimeTool } from '#gateway/core/runtime/runtime-tools.js';
import { toolInputSchema } from '#gateway/core/runtime/runtime-tools.js';
import { scheduleCreateSchema, schedulePatchSchema } from './schedule.js';
import type { Schedules } from './service.js';

const scheduleId = z.string().uuid();
const scheduleToolSchema = z.strictObject({
  action: z.enum([
    'list',
    'read',
    'history',
    'pause',
    'resume',
    'run_now',
    'delete',
    'create',
    'update',
  ]),
  scheduleId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  ...Object.fromEntries(
    Object.entries(scheduleCreateSchema.shape).map(([key, schema]) => [key, schema.optional()]),
  ),
});

const scheduleToolInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('read'), scheduleId }),
  z.strictObject({
    action: z.literal('history'),
    scheduleId,
    limit: z.number().int().min(1).max(100).optional(),
  }),
  z.strictObject({ action: z.literal('pause'), scheduleId }),
  z.strictObject({ action: z.literal('resume'), scheduleId }),
  z.strictObject({ action: z.literal('run_now'), scheduleId }),
  z.strictObject({ action: z.literal('delete'), scheduleId }),
  z.strictObject({ action: z.literal('create'), ...scheduleCreateSchema.shape }),
  z.strictObject({ action: z.literal('update'), scheduleId, ...schedulePatchSchema.shape }),
]);

export function scheduleTools(
  schedules: Schedules,
  tenantId: string,
  agentId: string,
  signal?: AbortSignal,
): RuntimeTool[] {
  return [
    {
      spec: {
        name: 'manage_schedules',
        description:
          'List, create, edit, pause, resume, run now, review history for, or delete this agent’s schedules. Schedules run in a chosen conversation or open a new one each time.',
        inputSchema: toolInputSchema(scheduleToolSchema),
      },
      async execute(input) {
        signal?.throwIfAborted();
        const parsed = scheduleToolInput.safeParse(input);
        if (!parsed.success)
          return { error: 'Provide a valid schedule action and its required fields.' };
        try {
          switch (parsed.data.action) {
            case 'list':
              return { schedules: await schedules.list(tenantId, agentId) };
            case 'read':
              return { schedule: await schedules.get(tenantId, agentId, parsed.data.scheduleId) };
            case 'history':
              return {
                runs: await schedules.history(
                  tenantId,
                  agentId,
                  parsed.data.scheduleId,
                  parsed.data.limit,
                ),
              };
            case 'create': {
              const { action: _action, ...input } = parsed.data;
              return { schedule: await schedules.create(tenantId, agentId, input, 'agent') };
            }
            case 'update': {
              const { action: _action, scheduleId: id, ...patch } = parsed.data;
              return { schedule: await schedules.update(tenantId, agentId, id, patch) };
            }
            case 'pause':
              return { schedule: await schedules.pause(tenantId, agentId, parsed.data.scheduleId) };
            case 'resume':
              return {
                schedule: await schedules.resume(tenantId, agentId, parsed.data.scheduleId),
              };
            case 'run_now':
              return { run: await schedules.runNow(tenantId, agentId, parsed.data.scheduleId) };
            case 'delete':
              await schedules.remove(tenantId, agentId, parsed.data.scheduleId);
              return { deleted: true };
          }
        } catch (error) {
          if (error instanceof Error) return { error: error.message };
          return { error: 'The schedule action could not be completed.' };
        }
      },
    },
  ];
}
