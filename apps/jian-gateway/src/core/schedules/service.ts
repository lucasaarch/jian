import { randomUUID } from 'node:crypto';
import {
  nextScheduleRun,
  type Schedule,
  type ScheduleCreate,
  ScheduleLimitError,
  type ScheduleModel,
  ScheduleNotFoundError,
  type ScheduleRun,
  ScheduleValidationError,
  scheduleCreateSchema,
  scheduleHistoryDays,
  schedulePatchSchema,
  validateScheduleTiming,
} from './schedule.js';
import type { ScheduleStore } from './store.js';

export class ScheduleConflictError extends Error {
  constructor() {
    super('This schedule changed. Read it again before updating it.');
    this.name = 'ScheduleConflictError';
  }
}

export class Schedules {
  private wakeWorker?: () => void;

  constructor(
    private readonly store: ScheduleStore,
    private readonly clock: () => number = Date.now,
  ) {}

  setWakeWorker(wake: () => void) {
    this.wakeWorker = wake;
  }

  async list(tenantId: string, agentId: string) {
    await this.assertAgent(tenantId, agentId);
    return this.store.list(tenantId, agentId);
  }

  async get(tenantId: string, agentId: string, scheduleId: string) {
    await this.assertAgent(tenantId, agentId);
    const schedule = await this.store.find(tenantId, agentId, scheduleId);
    if (!schedule) throw new ScheduleNotFoundError();
    return schedule;
  }

  async create(
    tenantId: string,
    agentId: string,
    input: unknown,
    createdBy: Schedule['createdBy'],
  ) {
    const data = scheduleCreateSchema.parse(input);
    const now = new Date(this.clock());
    const draft = this.fromInput(agentId, data, randomUUID(), createdBy, now);
    validateScheduleTiming(draft, now);
    if (data.conversationId) await this.assertConversation(tenantId, agentId, data.conversationId);
    const next = data.enabled ? nextScheduleRun(draft, now) : undefined;
    const schedule: Schedule = {
      ...draft,
      ...(next ? { nextRunAt: next.toISOString() } : {}),
    };
    if (!(await this.store.create(tenantId, schedule))) {
      if (!(await this.store.agentExists(tenantId, agentId))) throw new ScheduleNotFoundError();
      throw new ScheduleLimitError();
    }
    return schedule;
  }

  async update(tenantId: string, agentId: string, scheduleId: string, input: unknown) {
    const patch = schedulePatchSchema.parse(input);
    const current = await this.get(tenantId, agentId, scheduleId);
    const now = new Date(this.clock());
    const conversationId =
      patch.conversationId === undefined ? current.conversationId : patch.conversationId;
    if (conversationId) await this.assertConversation(tenantId, agentId, conversationId);
    if (conversationId && patch.model) {
      throw new ScheduleValidationError(
        'A schedule in a conversation uses that conversation’s model.',
      );
    }
    const model: Exclude<ScheduleModel, null> | null = conversationId
      ? null
      : patch.model === undefined
        ? current.model
        : patch.model;
    const timing =
      patch.at !== undefined
        ? { at: patch.at }
        : patch.cron !== undefined
          ? { cron: patch.cron }
          : {
              ...(current.at ? { at: current.at } : {}),
              ...(current.cron ? { cron: current.cron } : {}),
            };
    const schedule: Schedule = {
      ...current,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.instruction === undefined ? {} : { instruction: patch.instruction }),
      conversationId,
      model,
      ...(patch.timeZone === undefined ? {} : { timeZone: patch.timeZone }),
      ...timing,
      enabled: patch.enabled ?? current.enabled,
      updatedAt: now.toISOString(),
    };
    if (
      patch.at !== undefined ||
      patch.cron !== undefined ||
      patch.timeZone !== undefined ||
      patch.enabled
    ) {
      validateScheduleTiming(schedule, now);
    }
    const next = schedule.enabled ? nextScheduleRun(schedule, now) : undefined;
    if (next) schedule.nextRunAt = next.toISOString();
    else delete schedule.nextRunAt;
    const saved = await this.store.update(tenantId, schedule, current.updatedAt);
    if (!saved) {
      if (!(await this.store.find(tenantId, agentId, scheduleId)))
        throw new ScheduleNotFoundError();
      throw new ScheduleConflictError();
    }
    return saved;
  }

  async pause(tenantId: string, agentId: string, scheduleId: string) {
    return this.update(tenantId, agentId, scheduleId, { enabled: false });
  }

  async resume(tenantId: string, agentId: string, scheduleId: string) {
    return this.update(tenantId, agentId, scheduleId, { enabled: true });
  }

  async remove(tenantId: string, agentId: string, scheduleId: string) {
    await this.assertAgent(tenantId, agentId);
    if (!(await this.store.delete(tenantId, agentId, scheduleId)))
      throw new ScheduleNotFoundError();
  }

  async history(tenantId: string, agentId: string, scheduleId: string, limit = 50) {
    await this.get(tenantId, agentId, scheduleId);
    return this.store.history(tenantId, agentId, scheduleId, Math.max(1, Math.min(limit, 100)));
  }

  async runNow(tenantId: string, agentId: string, scheduleId: string): Promise<ScheduleRun> {
    await this.assertAgent(tenantId, agentId);
    const queued = await this.store.enqueueManual(
      tenantId,
      agentId,
      scheduleId,
      randomUUID(),
      new Date(this.clock()),
    );
    if (!queued) throw new ScheduleNotFoundError();
    this.wakeWorker?.();
    return queued;
  }

  async enqueueDue() {
    const now = new Date(this.clock());
    await this.store.prune(
      new Date(now.getTime() - scheduleHistoryDays * 86_400_000),
      new Date(now.getTime() - 7 * 86_400_000),
    );
    return this.store.enqueueDue(now, (schedule, after) => nextScheduleRun(schedule, after));
  }

  private fromInput(
    agentId: string,
    input: ScheduleCreate,
    id: string,
    createdBy: Schedule['createdBy'],
    now: Date,
  ): Schedule {
    const next = input.enabled ? nextScheduleRun(input, now) : undefined;
    return {
      id,
      agentId,
      name: input.name,
      instruction: input.instruction,
      conversationId: input.conversationId,
      model: input.model && input.model !== null ? input.model : null,
      ...(input.at ? { at: new Date(input.at).toISOString() } : {}),
      ...(input.cron ? { cron: input.cron } : {}),
      timeZone: input.timeZone,
      enabled: input.enabled,
      ...(next ? { nextRunAt: next.toISOString() } : {}),
      createdBy,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }

  private async assertAgent(tenantId: string, agentId: string) {
    if (!(await this.store.agentExists(tenantId, agentId))) throw new ScheduleNotFoundError();
  }

  private async assertConversation(tenantId: string, agentId: string, conversationId: string) {
    if (!(await this.store.conversationExists(tenantId, agentId, conversationId))) {
      throw new ScheduleValidationError('Choose a conversation belonging to this agent.');
    }
  }
}
