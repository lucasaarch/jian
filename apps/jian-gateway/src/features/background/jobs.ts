/**
 * Durable work shared by schedules, groups and messaging. A claim gives one
 * process the right to checkpoint a job until its lease expires. The job UUID
 * is the turn's request ID, so losing a process between admission and the
 * checkpoint still leaves one conversation run.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { db, type JianTransaction } from '#gateway/database/default.js';
import { TurnError } from '#gateway/features/conversations/turn-state.js';
import { startTurn } from '#gateway/features/conversations/turns.js';
import { readAgentDefaults } from '#gateway/features/defaults/selections.js';
import { chatModelProviders } from '#gateway/features/providers/accounts.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import {
  conversationMessages,
  conversations,
  backgroundJobs as jobs,
  conversationRuns as runs,
} from '#gateway/schema.js';

export type Job = typeof jobs.$inferSelect;
export type ClaimedJob = Job & { leaseId: string };
export type JobState = typeof jobs.$inferInsert.state;
export type JobMessage = Extract<
  Parameters<typeof startTurn>[0]['messages'][number],
  { role: 'user' }
>['content'];

export type JobOutcome =
  | { status: 'waiting'; runId?: string; conversationId?: string; delay?: number }
  | { status: 'succeeded'; runId: string; conversationId: string; text: string }
  | { status: 'failed'; error: string };

const jobLeaseMs = 18_000;
const activeStates = ['queued', 'running'] as const;

function due() {
  return and(
    gatewayTenantScope(jobs.tenantId),
    inArray(jobs.state, activeStates),
    lte(jobs.nextCheckAt, sql`clock_timestamp()`),
    or(isNull(jobs.leaseUntil), lt(jobs.leaseUntil, sql`clock_timestamp()`)),
  );
}

export function dueJobs(limit: number) {
  return db
    .select({ id: jobs.id, tenantId: jobs.tenantId })
    .from(jobs)
    .where(due())
    .orderBy(asc(jobs.nextCheckAt), asc(jobs.createdAt), asc(jobs.id))
    .limit(limit);
}

export async function claimJob(id: string) {
  const leaseId = randomUUID();
  const [row] = await db
    .update(jobs)
    .set({
      leaseId,
      leaseUntil: sql`clock_timestamp() + ${jobLeaseMs} * interval '1 millisecond'`,
      state: 'running',
      startedAt: sql`coalesce(${jobs.startedAt}, clock_timestamp())`,
    })
    .where(and(eq(jobs.id, id), due()))
    .returning();
  return row ? { ...row, leaseId } : undefined;
}

function lease(job: ClaimedJob) {
  return and(
    eq(jobs.id, job.id),
    eq(jobs.tenantId, job.tenantId),
    eq(jobs.leaseId, job.leaseId),
    gt(jobs.leaseUntil, sql`clock_timestamp()`),
  );
}

export async function isJobOwned(job: ClaimedJob) {
  const [row] = await db.select({ id: jobs.id }).from(jobs).where(lease(job));
  return Boolean(row);
}

export async function renewJob(job: ClaimedJob) {
  const [row] = await db
    .update(jobs)
    .set({
      leaseUntil: sql`clock_timestamp() + ${jobLeaseMs} * interval '1 millisecond'`,
    })
    .where(lease(job))
    .returning({ id: jobs.id });
  return Boolean(row);
}

export async function finishJob(tx: JianTransaction, job: ClaimedJob, outcome: JobOutcome) {
  const [row] = await tx
    .update(jobs)
    .set({
      leaseId: null,
      leaseUntil: null,
      state: outcome.status === 'waiting' ? 'running' : outcome.status,
      nextCheckAt: sql`clock_timestamp() + ${outcome.status === 'waiting' ? (outcome.delay ?? 1000) : 0} * interval '1 millisecond'`,
      ...('runId' in outcome ? { conversationRunId: outcome.runId } : {}),
      ...('conversationId' in outcome ? { conversationId: outcome.conversationId } : {}),
      ...(outcome.status === 'waiting' ? {} : { completedAt: sql`clock_timestamp()` }),
      ...(outcome.status === 'failed' ? { jobError: outcome.error } : {}),
      ...(outcome.status === 'succeeded' ? { resultText: outcome.text } : {}),
    })
    .where(lease(job))
    .returning({ id: jobs.id });
  return Boolean(row);
}

export async function boundJobModel(job: ClaimedJob) {
  if (job.provider && job.modelId && job.accountId)
    return { provider: job.provider, modelId: job.modelId, accountId: job.accountId };

  // A scheduled follow-up uses the most recently selected model in its thread.
  const [previous] =
    job.conversationId && job.kind === 'schedule'
      ? await db
          .select({ provider: runs.provider, modelId: runs.modelId, accountId: runs.accountId })
          .from(runs)
          .where(
            and(
              eq(runs.tenantId, job.tenantId),
              eq(runs.agentId, job.agentId),
              eq(runs.conversationId, job.conversationId),
            ),
          )
          .orderBy(desc(runs.createdAt), desc(runs.id))
          .limit(1)
      : [];
  const defaults = previous
    ? undefined
    : (await readAgentDefaults(db, job.tenantId, job.agentId))?.effective;
  const model = previous ?? defaults?.conversationModel;
  if (!job.provider && !model) return;
  const [saved] = await db
    .update(jobs)
    .set({
      provider: job.provider ?? model?.provider,
      modelId: job.modelId ?? model?.modelId,
      accountId:
        job.accountId ??
        (job.provider === undefined || job.provider === null || job.provider === model?.provider
          ? model?.accountId
          : undefined),
    })
    .where(lease(job))
    .returning({ provider: jobs.provider, modelId: jobs.modelId, accountId: jobs.accountId });
  if (saved?.provider && saved.modelId)
    return {
      provider: saved.provider,
      modelId: saved.modelId,
      accountId: saved.accountId ?? undefined,
    };
}

/**
 * Inspect existing admission before preparing input. A provider response or
 * transient HTTP/Redis failure never makes a finished turn run a second time.
 */
export async function advanceJob(
  job: ClaimedJob,
  prepareMessage?: () => Promise<JobMessage>,
): Promise<JobOutcome> {
  const [run] = await db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.tenantId, job.tenantId),
        eq(runs.agentId, job.agentId),
        eq(runs.requestId, job.id),
      ),
    );
  if (run) {
    const link = { runId: run.id, conversationId: run.conversationId };
    if (run.status === 'running') return { status: 'waiting', ...link };
    if (run.status !== 'completed')
      return { status: 'failed', error: 'The agent turn did not complete.' };
    const rows = await db
      .select({ text: conversationMessages.text })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.tenantId, job.tenantId),
          eq(conversationMessages.conversationId, run.conversationId),
          eq(conversationMessages.runId, run.id),
          eq(conversationMessages.role, 'assistant'),
        ),
      )
      .orderBy(asc(conversationMessages.sequence));
    return {
      status: 'succeeded',
      ...link,
      text: rows
        .map(({ text }) => text)
        .filter(Boolean)
        .join('\n\n'),
    };
  }

  const model = await boundJobModel(job);
  if (!model) return { status: 'failed', error: 'Choose a conversation model in Defaults.' };
  const provider = chatModelProviders.safeParse(model.provider);
  if (!provider.success)
    return { status: 'failed', error: 'Choose a supported conversation model.' };
  const content = prepareMessage ? await prepareMessage() : job.prompt;
  if (!(await isJobOwned(job))) return { status: 'waiting' };
  try {
    const link = await startTurn(
      {
        ...model,
        provider: provider.data,
        tenantId: job.tenantId,
        agentId: job.agentId,
        requestId: job.id,
        conversationId: job.conversationId ?? undefined,
        reasoningEffort: job.reasoningEffort ?? undefined,
        fast: job.fast ?? undefined,
        messages: [{ role: 'user', content }],
        inspectorBrowser: job.kind === 'channel',
      },
      undefined,
      { context: job.referenceContext ?? undefined },
    );
    return { status: 'waiting', ...link };
  } catch (error) {
    if (error instanceof TurnError) {
      if (error.status === 503 || error.status === 429) return { status: 'waiting', delay: 2000 };
      if (error.status === 409 && job.conversationId) {
        const [thread] = await db
          .select({ archivedAt: conversations.archivedAt })
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, job.tenantId),
              eq(conversations.agentId, job.agentId),
              eq(conversations.id, job.conversationId),
            ),
          );
        if (thread && !thread.archivedAt && error.message.includes('already has a running turn'))
          return { status: 'waiting', delay: 1500 };
      }
      return { status: 'failed', error: error.message };
    }
    throw error;
  }
}
