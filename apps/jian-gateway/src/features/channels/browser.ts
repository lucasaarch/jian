/**
 * Channel conversations have no initiating Desktop SSE connection. Let the
 * Inspector poll for the same persisted browser request that a normal turn
 * publishes over SSE, then use the normal claim and result fences.
 */
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '#gateway/database/default.js';
import { browserCommandSchema } from '#gateway/features/browser/protocol.js';
import { claimBrowserRequest } from '#gateway/features/conversations/tool-steps.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import {
  conversationToolCalls as calls,
  conversations,
  conversationRunEvents as events,
  conversationRuns as runs,
} from '#gateway/schema.js';

export async function claimChannelBrowserRequest(scope: ConversationScope) {
  const [pending] = await db
    .select({ id: calls.id, event: events.event })
    .from(calls)
    .innerJoin(runs, eq(runs.id, calls.runId))
    .innerJoin(conversations, eq(conversations.id, runs.conversationId))
    .innerJoin(
      events,
      and(eq(events.runId, runs.id), sql`${events.event}->>'requestId' = ${calls.id}::text`),
    )
    .where(
      and(
        eq(runs.tenantId, scope.tenantId),
        eq(runs.agentId, scope.agentId),
        eq(runs.conversationId, scope.conversationId),
        eq(runs.status, 'running'),
        eq(calls.status, 'running'),
        sql`${conversations.channel} is not null`,
        isNull(calls.browserClaimedAt),
        gt(calls.browserDeadline, sql`clock_timestamp()`),
        sql`${events.event}->>'type' = 'browser-request'`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1);
  if (!pending) return null;
  const command = browserCommandSchema.safeParse(pending.event.command);
  if (!command.success || !(await claimBrowserRequest(scope, pending.id))) return null;
  return {
    type: 'browser-request' as const,
    requestId: pending.id,
    conversationId: scope.conversationId,
    command: command.data,
  };
}
