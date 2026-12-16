/**
 * Project objective and worker records into the conversation toolbar. The
 * conversation worker uses the same rows to advance an objective and close
 * its workers under the run lease. Conversation owners can stop a worker.
 */
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { JianDatabase, JianTransaction } from '#gateway/database/default.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import {
  conversationObjectives as objectives,
  conversationWorkers as workers,
} from '#gateway/schema.js';

type Query = JianDatabase | JianTransaction;
const maxContinuations = 25;

export function objectiveScope(scope: ConversationScope) {
  return and(
    eq(objectives.tenantId, scope.tenantId),
    eq(objectives.agentId, scope.agentId),
    eq(objectives.conversationId, scope.conversationId),
  );
}

export async function readObjective(query: Query, scope: ConversationScope) {
  const [row] = await query
    .select({
      text: objectives.text,
      status: objectives.status,
      note: objectives.note,
      continuations: objectives.continuations,
    })
    .from(objectives)
    .where(objectiveScope(scope));
  return row ? { ...row, note: row.note ?? undefined } : null;
}

export function readWorkers(query: Query, runId: string) {
  return query
    .select()
    .from(workers)
    .where(eq(workers.runId, runId))
    .orderBy(asc(workers.createdAt), asc(workers.ordinal));
}

/** Count a continuation once, in the same transaction that advances the saved run. */
export async function advanceObjective(tx: JianTransaction, scope: ConversationScope) {
  const [updated] = await tx
    .update(objectives)
    .set({ continuations: sql`${objectives.continuations} + 1` })
    .where(
      and(
        objectiveScope(scope),
        eq(objectives.status, 'active'),
        lt(objectives.continuations, maxContinuations),
      ),
    )
    .returning({ count: objectives.continuations });
  return Boolean(updated);
}

export function blockObjectiveWhenExhausted(
  tx: JianTransaction,
  scope: ConversationScope,
  exhaustedTools: boolean,
) {
  return tx
    .update(objectives)
    .set({
      status: 'blocked',
      note: exhaustedTools
        ? 'The turn reached its tool limit. Send a new instruction to resume the objective.'
        : 'The objective reached its automatic continuation limit. Send a new instruction to resume.',
    })
    .where(
      and(
        objectiveScope(scope),
        eq(objectives.status, 'active'),
        exhaustedTools ? undefined : sql`${objectives.continuations} >= ${maxContinuations}`,
      ),
    );
}

export async function cancelWorkers(tx: JianTransaction, runId: string, id?: string) {
  const updated = await tx
    .update(workers)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(workers.runId, runId),
        eq(workers.status, 'running'),
        id ? eq(workers.id, id) : undefined,
      ),
    )
    .returning({ id: workers.id });
  return updated.length > 0;
}
