/**
 * Revocation fences already admitted runs and pending admissions. Use the
 * same request lock as Stop, so a reply racing with revocation is either
 * cancelled before admission or interrupted by the turn worker.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { JianTransaction } from '#gateway/database/default.js';
import { requestCancellation } from '#gateway/features/conversations/turn-state.js';
import { channelContacts as contacts, backgroundJobs as jobs } from '#gateway/schema.js';
import type { AgentScope } from './protocol.js';

export async function revokeChannelJobs(
  tx: JianTransaction,
  scope: AgentScope,
  restriction: { contactId: string } | { channelId: string },
) {
  const active = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .innerJoin(contacts, and(eq(jobs.subjectId, contacts.id), eq(jobs.tenantId, contacts.tenantId)))
    .where(
      and(
        eq(jobs.tenantId, scope.tenantId),
        eq(jobs.agentId, scope.agentId),
        eq(jobs.kind, 'channel'),
        'contactId' in restriction
          ? eq(contacts.id, restriction.contactId)
          : eq(contacts.channelId, restriction.channelId),
        inArray(jobs.state, ['queued', 'running']),
      ),
    )
    .orderBy(jobs.id);
  for (const job of active) await requestCancellation(scope, job.id, tx);
  const ids = active.map(({ id }) => id);
  if (ids.length)
    await tx
      .update(jobs)
      .set({
        state: 'failed',
        jobError: 'Channel access was revoked.',
        completedAt: sql`clock_timestamp()`,
        leaseId: null,
        leaseUntil: null,
      })
      .where(
        and(
          eq(jobs.tenantId, scope.tenantId),
          inArray(jobs.id, ids),
          inArray(jobs.state, ['queued', 'running']),
        ),
      );
}
