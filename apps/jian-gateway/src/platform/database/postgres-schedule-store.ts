import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type {
  ClaimedScheduleRun,
  Schedule,
  ScheduleRun,
  ScheduleRunInput,
} from '#gateway/core/schedules/schedule.js';
import { ScheduleLimitError } from '#gateway/core/schedules/schedule.js';
import type { ScheduleStore } from '#gateway/core/schedules/store.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { agents, scheduleRuns, schedules, sessions } from '#gateway/platform/database/schema.js';

const toSchedule = (row: typeof schedules.$inferSelect): Schedule => ({
  id: row.id,
  agentId: row.profileId,
  name: row.name,
  instruction: row.instruction,
  conversationId: row.sessionId,
  model: row.model as Schedule['model'],
  ...(row.at ? { at: row.at.toISOString() } : {}),
  ...(row.cron ? { cron: row.cron } : {}),
  timeZone: row.timeZone,
  enabled: row.enabled,
  ...(row.nextRunAt ? { nextRunAt: row.nextRunAt.toISOString() } : {}),
  ...(row.lastRunAt ? { lastRunAt: row.lastRunAt.toISOString() } : {}),
  ...(row.lastRunId ? { lastRunId: row.lastRunId } : {}),
  ...(row.lastError ? { lastError: row.lastError } : {}),
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const runInput = (schedule: Schedule): ScheduleRunInput => ({
  name: schedule.name,
  instruction: schedule.instruction,
  conversationId: schedule.conversationId,
  model: schedule.model,
});

const toScheduleRun = (row: typeof scheduleRuns.$inferSelect): ScheduleRun => ({
  id: row.id,
  scheduleId: row.scheduleId,
  dueAt: row.dueAt.toISOString(),
  manual: row.manual,
  status: row.status,
  ...(row.runId ? { runId: row.runId } : {}),
  ...(row.conversationId ? { conversationId: row.conversationId } : {}),
  ...(row.error ? { error: row.error } : {}),
  createdAt: row.createdAt.toISOString(),
  ...(row.startedAt ? { startedAt: row.startedAt.toISOString() } : {}),
  ...(row.completedAt ? { completedAt: row.completedAt.toISOString() } : {}),
});

export class PostgresScheduleStore implements ScheduleStore {
  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: LegacyJianDatabase;

  async agentExists(tenantId: string, agentId: string) {
    const [agent] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId), isNull(agents.archivedAt)))
      .limit(1);
    return Boolean(agent);
  }

  async conversationExists(tenantId: string, agentId: string, conversationId: string) {
    const [conversation] = await this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.tenantId, tenantId),
          eq(sessions.profileId, agentId),
          eq(sessions.id, conversationId),
          isNull(sessions.origin),
          sql`${sessions.channel} NOT IN ('learning', 'task', 'worker')`,
        ),
      )
      .limit(1);
    return Boolean(conversation);
  }

  async list(tenantId: string, agentId: string) {
    const rows = await this.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.tenantId, tenantId), eq(schedules.profileId, agentId)))
      .orderBy(asc(schedules.createdAt), asc(schedules.id));
    return rows.map(toSchedule);
  }

  async find(tenantId: string, agentId: string, scheduleId: string) {
    const [row] = await this.db
      .select()
      .from(schedules)
      .where(
        and(
          eq(schedules.tenantId, tenantId),
          eq(schedules.profileId, agentId),
          eq(schedules.id, scheduleId),
        ),
      )
      .limit(1);
    return row ? toSchedule(row) : undefined;
  }

  async create(tenantId: string, schedule: Schedule) {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.tenantId, tenantId),
            eq(agents.id, schedule.agentId),
            isNull(agents.archivedAt),
          ),
        )
        .for('update')
        .limit(1);
      if (!agent) return false;
      const [count] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(schedules)
        .where(and(eq(schedules.tenantId, tenantId), eq(schedules.profileId, schedule.agentId)));
      if ((count?.count ?? 0) >= 50) throw new ScheduleLimitError();
      await tx.insert(schedules).values(this.toScheduleRow(tenantId, schedule));
      return true;
    });
  }

  async update(tenantId: string, schedule: Schedule, expectedUpdatedAt: string) {
    const rows = await this.db
      .update(schedules)
      .set(this.toScheduleRow(tenantId, schedule))
      .where(
        and(
          eq(schedules.tenantId, tenantId),
          eq(schedules.profileId, schedule.agentId),
          eq(schedules.id, schedule.id),
          eq(schedules.updatedAt, new Date(expectedUpdatedAt)),
        ),
      )
      .returning();
    return rows[0] ? toSchedule(rows[0]) : undefined;
  }

  async delete(tenantId: string, agentId: string, scheduleId: string) {
    const rows = await this.db
      .delete(schedules)
      .where(
        and(
          eq(schedules.tenantId, tenantId),
          eq(schedules.profileId, agentId),
          eq(schedules.id, scheduleId),
        ),
      )
      .returning({ id: schedules.id });
    return rows.length > 0;
  }

  async history(tenantId: string, agentId: string, scheduleId: string, limit: number) {
    const rows = await this.db
      .select()
      .from(scheduleRuns)
      .where(
        and(
          eq(scheduleRuns.tenantId, tenantId),
          eq(scheduleRuns.profileId, agentId),
          eq(scheduleRuns.scheduleId, scheduleId),
        ),
      )
      .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
      .limit(limit);
    return rows.map(toScheduleRun);
  }

  async enqueueManual(
    tenantId: string,
    agentId: string,
    scheduleId: string,
    runId: string,
    now: Date,
  ) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schedules)
        .where(
          and(
            eq(schedules.tenantId, tenantId),
            eq(schedules.profileId, agentId),
            eq(schedules.id, scheduleId),
          ),
        )
        .for('update')
        .limit(1);
      if (!row) return undefined;
      const schedule = toSchedule(row);
      const [inserted] = await tx
        .insert(scheduleRuns)
        .values({
          tenantId,
          id: runId,
          scheduleId,
          profileId: agentId,
          dueAt: now,
          manual: true,
          status: 'queued',
          input: runInput(schedule),
          createdAt: now,
        })
        .returning();
      return inserted ? toScheduleRun(inserted) : undefined;
    });
  }

  async enqueueDue(now: Date, nextRun: (schedule: Schedule, after: Date) => Date | undefined) {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(schedules)
        .where(
          and(
            eq(schedules.enabled, true),
            isNotNull(schedules.nextRunAt),
            lte(schedules.nextRunAt, now),
          ),
        )
        .orderBy(asc(schedules.nextRunAt), asc(schedules.id))
        .limit(50)
        .for('update', { skipLocked: true });
      for (const row of rows) {
        const schedule = toSchedule(row);
        const dueAt = row.nextRunAt ?? now;
        const next = nextRun(schedule, now);
        await tx
          .update(schedules)
          .set({
            nextRunAt: next ?? null,
            enabled: Boolean(schedule.cron),
            updatedAt: now,
          })
          .where(
            and(
              eq(schedules.tenantId, row.tenantId),
              eq(schedules.profileId, row.profileId),
              eq(schedules.id, row.id),
            ),
          );
        await tx.insert(scheduleRuns).values({
          tenantId: row.tenantId,
          id: randomUUID(),
          scheduleId: row.id,
          profileId: row.profileId,
          dueAt,
          manual: false,
          status: 'queued',
          input: runInput(schedule),
          createdAt: now,
        });
      }
      return rows.length;
    });
  }

  async claimRuns(workerId: string, now: Date, leaseUntil: Date, limit: number) {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(scheduleRuns)
        .where(
          or(
            eq(scheduleRuns.status, 'queued'),
            and(eq(scheduleRuns.status, 'running'), lte(scheduleRuns.leaseUntil, now)),
          ),
        )
        .orderBy(asc(scheduleRuns.createdAt), asc(scheduleRuns.id))
        .limit(limit)
        .for('update', { skipLocked: true });
      const claimed: ClaimedScheduleRun[] = [];
      for (const row of rows) {
        if (!row.input) continue;
        const [updated] = await tx
          .update(scheduleRuns)
          .set({
            status: 'running',
            leaseOwner: workerId,
            leaseUntil,
            startedAt: row.startedAt ?? now,
            attempts: row.attempts + 1,
          })
          .where(and(eq(scheduleRuns.id, row.id), eq(scheduleRuns.tenantId, row.tenantId)))
          .returning();
        if (!updated) continue;
        claimed.push({
          ...toScheduleRun(updated),
          tenantId: updated.tenantId,
          agentId: updated.profileId,
          input: row.input,
          leaseOwner: workerId,
        });
      }
      return claimed;
    });
  }

  async renewLease(runId: string, workerId: string, leaseUntil: Date) {
    const rows = await this.db
      .update(scheduleRuns)
      .set({ leaseUntil })
      .where(
        and(
          eq(scheduleRuns.id, runId),
          eq(scheduleRuns.status, 'running'),
          eq(scheduleRuns.leaseOwner, workerId),
        ),
      )
      .returning({ id: scheduleRuns.id });
    return rows.length > 0;
  }

  async completeRun(
    runId: string,
    workerId: string,
    result: { runId?: string; conversationId?: string; error?: string },
    completedAt: Date,
  ) {
    return this.db.transaction(async (tx) => {
      const [run] = await tx
        .update(scheduleRuns)
        .set({
          status: result.error ? 'failed' : 'succeeded',
          ...(result.runId ? { runId: result.runId } : {}),
          ...(result.conversationId ? { conversationId: result.conversationId } : {}),
          error: result.error?.slice(0, 1_000) ?? null,
          completedAt,
          leaseOwner: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(scheduleRuns.id, runId),
            eq(scheduleRuns.status, 'running'),
            eq(scheduleRuns.leaseOwner, workerId),
          ),
        )
        .returning({
          tenantId: scheduleRuns.tenantId,
          agentId: scheduleRuns.profileId,
          scheduleId: scheduleRuns.scheduleId,
          runId: scheduleRuns.runId,
          error: scheduleRuns.error,
        });
      if (!run) return false;
      await tx
        .update(schedules)
        .set({
          lastRunAt: completedAt,
          ...(run.runId ? { lastRunId: run.runId } : {}),
          lastError: run.error,
          updatedAt: completedAt,
        })
        .where(
          and(
            eq(schedules.tenantId, run.tenantId),
            eq(schedules.profileId, run.agentId),
            eq(schedules.id, run.scheduleId),
          ),
        );
      return true;
    });
  }

  async prune(historyBefore: Date, completedOneTimeBefore: Date) {
    await this.db.transaction(async (tx) => {
      await tx.delete(scheduleRuns).where(lt(scheduleRuns.createdAt, historyBefore));
      await tx
        .delete(schedules)
        .where(
          and(
            isNull(schedules.cron),
            eq(schedules.enabled, false),
            isNotNull(schedules.lastRunAt),
            lte(schedules.lastRunAt, completedOneTimeBefore),
          ),
        );
    });
  }

  private toScheduleRow(tenantId: string, schedule: Schedule) {
    return {
      tenantId,
      id: schedule.id,
      profileId: schedule.agentId,
      sessionId: schedule.conversationId,
      model: schedule.model,
      name: schedule.name,
      instruction: schedule.instruction,
      at: schedule.at ? new Date(schedule.at) : null,
      cron: schedule.cron ?? null,
      timeZone: schedule.timeZone,
      enabled: schedule.enabled,
      nextRunAt: schedule.nextRunAt ? new Date(schedule.nextRunAt) : null,
      lastRunAt: schedule.lastRunAt ? new Date(schedule.lastRunAt) : null,
      lastRunId: schedule.lastRunId ?? null,
      lastError: schedule.lastError ?? null,
      createdBy: schedule.createdBy,
      createdAt: new Date(schedule.createdAt),
      updatedAt: new Date(schedule.updatedAt),
    };
  }
}
