/**
 * Keep the schedule definition separate from its immutable run requests.
 * A PostgreSQL row lock advances a recurrence and writes its job together.
 * Manual runs use the same executor and do not change the next occurrence.
 */
import { and, asc, count, desc, eq, lt, lte, sql } from 'drizzle-orm';
import { db, type JianTransaction } from '#gateway/database/default.js';
import type { Job } from '#gateway/features/background/jobs.js';
import {
  type AgentScope,
  lockConversation,
  readTurnAgent,
} from '#gateway/features/conversations/turn-state.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import { agents, backgroundJobs as jobs, agentSchedules as schedules } from '#gateway/schema.js';
import {
  nextScheduleRun,
  type Schedule,
  type ScheduleCreate,
  ScheduleLimitError,
  ScheduleNotFoundError,
  type SchedulePatch,
  type ScheduleRun,
  ScheduleValidationError,
  scheduleLimit,
  validateScheduleTiming,
} from './protocol.js';

type Row = typeof schedules.$inferSelect;
type Scope = AgentScope & { scheduleId: string };

function agentScope(scope: AgentScope) {
  return and(eq(schedules.tenantId, scope.tenantId), eq(schedules.agentId, scope.agentId));
}

function scheduleScope(scope: Scope) {
  return and(agentScope(scope), eq(schedules.id, scope.scheduleId));
}

function jobScope(scope: Scope) {
  return and(
    eq(jobs.kind, 'schedule'),
    eq(jobs.tenantId, scope.tenantId),
    eq(jobs.agentId, scope.agentId),
    eq(jobs.subjectId, scope.scheduleId),
  );
}

function runView(row: Job): ScheduleRun {
  return {
    id: row.id,
    scheduleId: row.subjectId,
    dueAt: row.dueAt.toISOString(),
    manual: row.manual,
    status: row.state,
    runId: row.conversationRunId ?? undefined,
    conversationId: row.conversationId ?? undefined,
    error: row.jobError ?? undefined,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString(),
    completedAt: row.completedAt?.toISOString(),
  };
}

function view(row: Row, last?: Job): Schedule {
  return {
    id: row.id,
    agentId: row.agentId,
    name: row.name,
    instruction: row.instruction,
    conversationId: row.conversationId,
    model:
      row.provider && row.provider !== 'replicate' && row.modelId
        ? { provider: row.provider, modelId: row.modelId, accountId: row.accountId ?? undefined }
        : null,
    at: row.at?.toISOString(),
    cron: row.cron ?? undefined,
    timeZone: row.timeZone,
    enabled: row.enabled,
    nextRunAt: row.nextRunAt?.toISOString(),
    lastRunAt: last?.startedAt?.toISOString(),
    lastRunId: last?.id,
    lastError: last?.jobError ?? undefined,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listSchedules(scope: AgentScope) {
  await readTurnAgent(scope);
  const rows = await db
    .select()
    .from(schedules)
    .where(agentScope(scope))
    .orderBy(desc(schedules.createdAt));
  const latest = await db
    .selectDistinctOn([jobs.subjectId])
    .from(jobs)
    .where(
      and(
        eq(jobs.tenantId, scope.tenantId),
        eq(jobs.agentId, scope.agentId),
        eq(jobs.kind, 'schedule'),
      ),
    )
    .orderBy(jobs.subjectId, desc(jobs.createdAt), desc(jobs.id));
  const bySchedule = new Map(latest.map((row) => [row.subjectId, row]));
  return rows.map((row) => view(row, bySchedule.get(row.id)));
}

async function readScoped(scope: Scope) {
  const [row] = await db.select().from(schedules).where(scheduleScope(scope));
  if (!row) throw new ScheduleNotFoundError();
  return row;
}

export async function getSchedule(scope: Scope) {
  const row = await readScoped(scope);
  const [last] = await db
    .select()
    .from(jobs)
    .where(jobScope(scope))
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  return view(row, last);
}

function timing(input: Pick<Schedule, 'at' | 'cron' | 'timeZone' | 'enabled'>, now: Date) {
  return {
    at: input.at ? new Date(input.at) : null,
    cron: input.cron ?? null,
    timeZone: input.timeZone,
    enabled: input.enabled,
    nextRunAt: input.enabled ? (nextScheduleRun(input, now) ?? null) : null,
  };
}

function selection(model: Schedule['model'] | undefined) {
  return {
    provider: model?.provider ?? null,
    accountId: model?.accountId ?? null,
    modelId: model?.modelId ?? null,
  };
}

async function verifyDestination(
  tx: JianTransaction,
  scope: AgentScope,
  input: Pick<Schedule, 'conversationId' | 'model'>,
) {
  if (!input.conversationId) return;
  if (input.model)
    throw new ScheduleValidationError('Use the conversation’s model for this schedule.');
  const thread = await lockConversation(tx, { ...scope, conversationId: input.conversationId });
  if (thread.archivedAt)
    throw new ScheduleValidationError('Restore the conversation before scheduling.');
}

export function createSchedule(
  scope: AgentScope,
  input: ScheduleCreate,
  createdBy: Schedule['createdBy'] = 'owner',
) {
  const now = new Date();
  validateScheduleTiming(input, now);
  return db.transaction(async (tx) => {
    // Serialize the limit check with concurrent creations for this agent.
    await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)))
      .for('update');
    await readTurnAgent(scope, tx);
    await verifyDestination(tx, scope, { ...input, model: input.model ?? null });
    const [existing] = await tx.select({ count: count() }).from(schedules).where(agentScope(scope));
    if ((existing?.count ?? 0) >= scheduleLimit) throw new ScheduleLimitError();

    const [row] = await tx
      .insert(schedules)
      .values({
        ...scope,
        name: input.name,
        instruction: input.instruction,
        conversationId: input.conversationId,
        createdBy,
        ...timing(input, now),
        ...selection(input.model),
      })
      .returning();
    if (!row) throw new Error('PostgreSQL did not return the schedule.');
    return view(row);
  });
}

export async function updateSchedule(scope: Scope, patch: SchedulePatch) {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(schedules).where(scheduleScope(scope)).for('update');
    if (!row) throw new ScheduleNotFoundError();
    const existing = view(row);
    const input = {
      ...existing,
      ...patch,
      at: patch.at ?? (patch.cron ? undefined : existing.at),
      cron: patch.cron ?? (patch.at ? undefined : existing.cron),
    };
    const now = new Date();
    const reschedule =
      patch.at !== undefined ||
      patch.cron !== undefined ||
      patch.enabled !== undefined ||
      patch.timeZone !== undefined;
    if (patch.at || patch.cron || (patch.enabled && !existing.enabled) || patch.timeZone)
      validateScheduleTiming(input, now);
    await verifyDestination(tx, scope, input);
    await tx
      .update(schedules)
      .set({
        name: input.name,
        instruction: input.instruction,
        conversationId: input.conversationId,
        ...(reschedule ? timing(input, now) : {}),
        ...selection(input.model),
        updatedAt: now,
      })
      .where(scheduleScope(scope));
  });
  return getSchedule(scope);
}

export async function deleteSchedule(scope: Scope) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(schedules)
      .where(scheduleScope(scope))
      .returning({ id: schedules.id });
    if (!row) throw new ScheduleNotFoundError();
    await tx.delete(jobs).where(jobScope(scope));
  });
}

export async function scheduleHistory(scope: Scope, limit = 50) {
  await readScoped(scope);
  const rows = await db
    .select()
    .from(jobs)
    .where(jobScope(scope))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(limit);
  return rows.map(runView);
}

function enqueueSchedule(tx: JianTransaction, row: Row, dueAt: Date, manual: boolean) {
  return tx
    .insert(jobs)
    .values({
      tenantId: row.tenantId,
      agentId: row.agentId,
      kind: 'schedule',
      subjectId: row.id,
      dueAt,
      manual,
      prompt: row.instruction,
      conversationId: row.conversationId,
      provider: row.provider,
      accountId: row.accountId,
      modelId: row.modelId,
    })
    .onConflictDoNothing()
    .returning();
}

export function runScheduleNow(scope: Scope) {
  return db.transaction(async (tx) => {
    const [schedule] = await tx.select().from(schedules).where(scheduleScope(scope)).for('update');
    if (!schedule) throw new ScheduleNotFoundError();
    const [pending] = await tx
      .select()
      .from(jobs)
      .where(
        and(jobScope(scope), eq(jobs.manual, true), sql`${jobs.state} IN ('queued', 'running')`),
      )
      .limit(1);
    if (pending) return runView(pending);
    const [row] = await enqueueSchedule(tx, schedule, new Date(), true);
    if (!row) throw new Error('PostgreSQL did not queue the schedule.');
    return runView(row);
  });
}

export async function queueDueSchedules() {
  await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(schedules)
      .where(
        and(
          eq(schedules.enabled, true),
          gatewayTenantScope(schedules.tenantId),
          lte(schedules.nextRunAt, sql`clock_timestamp()`),
          sql`not exists (
        select 1 from ${jobs}
        where tenant_id = ${schedules.tenantId}
          and subject_id = ${schedules.id}
          and kind = 'schedule'
          and state in ('queued', 'running')
      )`,
        ),
      )
      .orderBy(asc(schedules.nextRunAt))
      .limit(24)
      .for('update', { skipLocked: true });

    const now = new Date();
    for (const row of due) {
      if (!row.nextRunAt) continue;
      await enqueueSchedule(tx, row, row.nextRunAt, false);
      await tx
        .update(schedules)
        .set({
          // When the service was down, run the missed occurrence once and resume from now.
          nextRunAt: nextScheduleRun(view(row), now) ?? null,
          updatedAt: now,
        })
        .where(eq(schedules.id, row.id));
    }
  });
}

export async function pruneScheduleHistory() {
  await db
    .delete(jobs)
    .where(
      and(
        eq(jobs.kind, 'schedule'),
        gatewayTenantScope(jobs.tenantId),
        lt(jobs.completedAt, sql`clock_timestamp() - interval '30 days'`),
      ),
    );
}
