import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';
import { chatProviderKinds } from '#gateway/core/providers/provider.js';

export const scheduleLimit = 50;
export const scheduleMinimumIntervalMinutes = 5;
export const scheduleHistoryDays = 30;
export const scheduleDoneDays = 7;
export const schedulePollMs = 1_000;
export const scheduleLeaseMs = 120_000;
export const scheduleLeaseHeartbeatMs = 30_000;
export const scheduleRunConcurrency = 4;

const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Use a valid IANA time zone.');

const model = z
  .strictObject({
    provider: z.enum(chatProviderKinds),
    modelId: z.string().trim().min(1).max(200),
    accountId: z.string().uuid().optional(),
  })
  .nullable();

export function coerceScheduleAt(value: unknown, nowMs = Date.now()): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const relative = /^\+(\d+)([smhd])$/i.exec(trimmed);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2]?.toLowerCase();
    const multiplier =
      unit === 's' ? 1_000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
    return new Date(nowMs + amount * multiplier).toISOString();
  }
  let normalized = trimmed.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
  normalized = normalized.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) normalized += ':00';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(normalized)) normalized += 'Z';
  return normalized;
}

const at = z.preprocess(
  (value) => coerceScheduleAt(value),
  z.iso.datetime({ offset: true }).optional(),
);
const cron = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  z
    .string()
    .trim()
    .regex(/^(\S+\s+){4}\S+$/, 'Cron must have five fields.')
    .optional(),
);

const oneTiming = (value: { at?: string; cron?: string }) =>
  Boolean(value.at) !== Boolean(value.cron);

export const scheduleCreateSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    instruction: z.string().trim().min(1).max(4_000),
    conversationId: z.uuid().nullable().default(null),
    model: model.optional(),
    at,
    cron,
    timeZone,
    enabled: z.boolean().default(true),
  })
  .refine(oneTiming, { message: 'Provide either at or cron.', path: ['at'] })
  .refine((value) => !value.conversationId || !value.model, {
    message: 'A schedule in a conversation uses that conversation’s model.',
    path: ['model'],
  });

export const schedulePatchSchema = z
  .strictObject({
    name: scheduleCreateSchema.shape.name.optional(),
    instruction: scheduleCreateSchema.shape.instruction.optional(),
    conversationId: z.uuid().nullable().optional(),
    model: model.optional(),
    at,
    cron,
    timeZone: timeZone.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => !(value.at && value.cron), {
    message: 'Provide at or cron, not both.',
    path: ['cron'],
  });

export const scheduleModelSchema = model;
export const scheduleTimeZoneSchema = timeZone;

export type ScheduleModel = z.infer<typeof model>;
export type ScheduleCreate = z.infer<typeof scheduleCreateSchema>;
export type SchedulePatch = z.infer<typeof schedulePatchSchema>;
export type ScheduleStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface Schedule {
  id: string;
  agentId: string;
  name: string;
  instruction: string;
  conversationId: string | null;
  model: Exclude<ScheduleModel, null> | null;
  at?: string;
  cron?: string;
  timeZone: string;
  enabled: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
  lastRunId?: string;
  lastError?: string;
  createdBy: 'owner' | 'agent';
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRunInput {
  name: string;
  instruction: string;
  conversationId: string | null;
  model?: Exclude<ScheduleModel, null> | null;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  dueAt: string;
  manual: boolean;
  status: ScheduleStatus;
  runId?: string;
  conversationId?: string;
  error?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ClaimedScheduleRun extends ScheduleRun {
  tenantId: string;
  agentId: string;
  input: ScheduleRunInput;
  leaseOwner: string;
}

export function nextScheduleRun(
  schedule: Pick<Schedule, 'at' | 'cron' | 'timeZone'>,
  after: Date,
): Date | undefined {
  if (schedule.at) {
    const date = new Date(schedule.at);
    return date > after ? date : undefined;
  }
  if (!schedule.cron) return undefined;
  return CronExpressionParser.parse(schedule.cron, { currentDate: after, tz: schedule.timeZone })
    .next()
    .toDate();
}

export function validateScheduleTiming(
  timing: Pick<Schedule, 'at' | 'cron' | 'timeZone'>,
  now: Date,
) {
  if (timing.at && new Date(timing.at) <= now)
    throw new ScheduleValidationError('That time has passed.');
  if (!timing.cron) return;
  let dates: Date[];
  try {
    const expression = CronExpressionParser.parse(timing.cron, { tz: timing.timeZone });
    dates = Array.from({ length: 4 }, () => expression.next().toDate());
  } catch {
    throw new ScheduleValidationError('That cron expression or time zone is invalid.');
  }
  if (timing.cron.trim().split(/\s+/).length !== 5)
    throw new ScheduleValidationError('Cron must have five fields.');
  for (let index = 1; index < dates.length; index += 1) {
    const previous = dates[index - 1];
    const current = dates[index];
    if (
      previous &&
      current &&
      (current.getTime() - previous.getTime()) / 60_000 < scheduleMinimumIntervalMinutes
    )
      throw new ScheduleValidationError(
        `Schedules must run at least ${scheduleMinimumIntervalMinutes} minutes apart.`,
      );
  }
}

export class ScheduleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScheduleValidationError';
  }
}

export class ScheduleLimitError extends Error {
  constructor() {
    super(`An agent can have up to ${scheduleLimit} schedules.`);
    this.name = 'ScheduleLimitError';
  }
}

export class ScheduleNotFoundError extends Error {
  constructor() {
    super('Schedule not found.');
    this.name = 'ScheduleNotFoundError';
  }
}

export const scheduleResponseSchema = z.strictObject({
  id: z.uuid(),
  agentId: z.uuid(),
  name: z.string(),
  instruction: z.string(),
  conversationId: z.uuid().nullable(),
  model: model,
  at: z.iso.datetime({ offset: true }).optional(),
  cron: z.string().optional(),
  timeZone: z.string(),
  enabled: z.boolean(),
  nextRunAt: z.iso.datetime({ offset: true }).optional(),
  lastRunAt: z.iso.datetime({ offset: true }).optional(),
  lastRunId: z.uuid().optional(),
  lastError: z.string().optional(),
  createdBy: z.enum(['owner', 'agent']),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const scheduleRunResponseSchema = z.strictObject({
  id: z.uuid(),
  scheduleId: z.uuid(),
  dueAt: z.iso.datetime({ offset: true }),
  manual: z.boolean(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']),
  runId: z.uuid().optional(),
  conversationId: z.uuid().optional(),
  error: z.string().optional(),
  createdAt: z.iso.datetime({ offset: true }),
  startedAt: z.iso.datetime({ offset: true }).optional(),
  completedAt: z.iso.datetime({ offset: true }).optional(),
});
