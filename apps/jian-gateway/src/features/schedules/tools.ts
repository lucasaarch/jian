/** Schedule tools call the same scoped operations as the Desktop. Auto protects mutations. */
import { z } from 'zod';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { scheduleCreateSchema, schedulePatchSchema } from './protocol.js';
import {
  createSchedule,
  deleteSchedule,
  getSchedule,
  listSchedules,
  runScheduleNow,
  scheduleHistory,
  updateSchedule,
} from './schedules.js';

const scheduleId = z.uuid();
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('read'), scheduleId }),
  z.strictObject({
    action: z.literal('history'),
    scheduleId,
    limit: z.number().int().min(1).max(100).optional(),
  }),
  z.strictObject({ action: z.enum(['pause', 'resume', 'run_now', 'delete']), scheduleId }),
  z.strictObject({ action: z.literal('create'), ...scheduleCreateSchema.shape }),
  z.strictObject({ action: z.literal('update'), scheduleId, ...schedulePatchSchema.shape }),
]);

export const scheduleTools = [
  defineTool(
    'manage_schedules',
    'List or manage this agent’s scheduled tasks. Tasks can open a new conversation or continue one on their own.',
    input,
    ({ action }) => action !== 'list' && action !== 'read' && action !== 'history',
    async ({ tenantId, agentId }, { action, ...details }) => {
      const agent = { tenantId, agentId };
      const selected =
        'scheduleId' in details ? { ...agent, scheduleId: details.scheduleId } : undefined;

      try {
        if (action === 'list') return { schedules: await listSchedules(agent) };
        if (action === 'create')
          return {
            schedule: await createSchedule(agent, scheduleCreateSchema.parse(details), 'agent'),
          };
        if (!selected) return { error: 'Choose a schedule.' };

        switch (action) {
          case 'read':
            return { schedule: await getSchedule(selected) };
          case 'history':
            return {
              runs: await scheduleHistory(selected, 'limit' in details ? details.limit : undefined),
            };
          case 'pause':
          case 'resume':
            return { schedule: await updateSchedule(selected, { enabled: action === 'resume' }) };
          case 'run_now':
            return { run: await runScheduleNow(selected) };
          case 'update': {
            const { scheduleId: _id, ...patch } = details as { scheduleId: string };
            return { schedule: await updateSchedule(selected, schedulePatchSchema.parse(patch)) };
          }
          case 'delete':
            await deleteSchedule(selected);
            return { deleted: true };
        }
      } catch (error) {
        if (error instanceof z.ZodError)
          return { error: 'Provide valid timing or schedule settings.' };
        throw error;
      }
    },
  ),
];
