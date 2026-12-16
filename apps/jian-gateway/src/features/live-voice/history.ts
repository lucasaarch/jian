/**
 * Maintain a durable history for a realtime socket. One call per tenant can
 * publish a heartbeat. A new replica can retire stale calls, and transcript
 * checkpoints survive an abrupt socket or Gateway exit. Typed messages use
 * the normal conversation sequence and attachment index.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lt, max, sql } from 'drizzle-orm';
import { db, type JianTransaction } from '#gateway/database/default.js';
import {
  type AgentScope,
  type ConversationScope,
  lockConversation,
} from '#gateway/features/conversations/turn-state.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { indexAttachments } from '#gateway/features/media/storage.js';
import { conversations, liveCalls, conversationMessages as messages } from '#gateway/schema.js';
import { LiveVoiceError } from './protocol.js';
import type { LiveMessageContent } from './transcript.js';

export type CallScope = ConversationScope & { callId: string };

function historyScope(scope: AgentScope & { conversationId: string }) {
  return and(
    eq(messages.tenantId, scope.tenantId),
    eq(messages.conversationId, scope.conversationId),
  );
}

function callScope(scope: CallScope) {
  return and(
    eq(liveCalls.id, scope.callId),
    eq(liveCalls.tenantId, scope.tenantId),
    eq(liveCalls.agentId, scope.agentId),
    eq(liveCalls.conversationId, scope.conversationId),
  );
}

async function appendVoiceMessage(
  tx: JianTransaction,
  scope: ConversationScope,
  id: string,
  role: 'user' | 'assistant',
  content: LiveMessageContent,
  delegated = false,
) {
  const [last] = await tx
    .select({ sequence: max(messages.sequence) })
    .from(messages)
    .where(historyScope(scope));
  const entry = {
    id,
    tenantId: scope.tenantId,
    conversationId: scope.conversationId,
    sequence: (last?.sequence ?? 0) + 1,
    role,
    text: typeof content === 'string' ? content : null,
    parts: Array.isArray(content) ? content : null,
    liveDelegated: delegated,
  };
  const [added] = await tx
    .insert(messages)
    .values(entry)
    .onConflictDoNothing()
    .returning({ id: messages.id });
  if (added) await indexAttachments(tx, scope, [entry]);
  return Boolean(added);
}

export function openCallHistory(input: AgentScope & { callId: string; conversationId?: string }) {
  return db.transaction(async (tx) => {
    const { tenantId, agentId, callId } = input;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`live:${tenantId}`}, 0))`);

    // A session without a recent heartbeat cannot keep the slot after a replica crash.
    await tx
      .update(liveCalls)
      .set({ endedAt: sql`${liveCalls.heartbeatAt}`, summaryReady: true })
      .where(
        and(
          eq(liveCalls.tenantId, tenantId),
          isNull(liveCalls.endedAt),
          lt(liveCalls.heartbeatAt, sql`clock_timestamp() - interval '25 seconds'`),
        ),
      );
    const [busy] = await tx
      .select({ id: liveCalls.id })
      .from(liveCalls)
      .where(and(eq(liveCalls.tenantId, tenantId), isNull(liveCalls.endedAt)));
    if (busy)
      throw new LiveVoiceError(409, 'End the current live session before starting another.');

    const conversationId = input.conversationId ?? randomUUID();
    const scope = { tenantId, agentId, conversationId, callId };
    if (input.conversationId) {
      const thread = await lockConversation(tx, scope);
      if (thread.archivedAt)
        throw new LiveVoiceError(409, 'Restore the conversation before calling.');
    } else {
      await tx
        .insert(conversations)
        .values({ id: conversationId, tenantId, agentId, title: 'Voice call' });
    }

    const messageId = randomUUID();
    await appendVoiceMessage(tx, scope, messageId, 'assistant', '');
    await tx.insert(liveCalls).values({ id: callId, tenantId, agentId, conversationId, messageId });
    await recordGatewayChange(tx, tenantId, {
      resource: 'conversations',
      action: input.conversationId ? 'updated' : 'created',
      id: conversationId,
      agentId,
    });
    return scope;
  });
}

export async function checkpointCall(scope: CallScope, transcript: string) {
  const [saved] = await db
    .update(liveCalls)
    .set({ transcript, heartbeatAt: new Date() })
    .where(and(callScope(scope), isNull(liveCalls.endedAt)))
    .returning({ id: liveCalls.id });
  return Boolean(saved);
}

export async function storeLiveMessage(
  scope: CallScope,
  id: string,
  content: LiveMessageContent,
  delegated: boolean,
) {
  return db.transaction(async (tx) => {
    await lockConversation(tx, scope);
    const [open] = await tx
      .select({ id: liveCalls.id })
      .from(liveCalls)
      .where(and(callScope(scope), isNull(liveCalls.endedAt)));
    if (!open) throw new LiveVoiceError(404, 'The voice session has ended.');
    const added = await appendVoiceMessage(tx, scope, id, 'user', content, delegated);
    if (!added) {
      const equal =
        typeof content === 'string'
          ? eq(messages.text, content)
          : sql`${messages.parts} = ${JSON.stringify(content)}::jsonb`;
      const [prior] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(historyScope(scope), eq(messages.id, id), eq(messages.role, 'user'), equal));
      if (!prior) throw new LiveVoiceError(409, 'The live message ID was already used.');
    }
    return added;
  });
}

/** Allow the Desktop to recover the same conversation after a lost end response. */
export async function findEndedCall(tenantId: string, id: string) {
  const [call] = await db
    .select({ conversationId: liveCalls.conversationId })
    .from(liveCalls)
    .where(
      and(
        eq(liveCalls.id, id),
        eq(liveCalls.tenantId, tenantId),
        sql`${liveCalls.endedAt} IS NOT NULL`,
      ),
    );
  return call;
}

export async function finishCall(scope: CallScope, transcript: string, willSummarize: boolean) {
  return db.transaction(async (tx) => {
    await lockConversation(tx, scope);
    const endedAt = new Date();
    const [saved] = await tx
      .update(liveCalls)
      .set({ transcript, endedAt, summaryReady: !willSummarize })
      .where(and(callScope(scope), isNull(liveCalls.endedAt)))
      .returning({ id: liveCalls.id, messageId: liveCalls.messageId });
    if (saved) {
      const [last] = await tx
        .select({ sequence: max(messages.sequence) })
        .from(messages)
        .where(historyScope(scope));
      await tx
        .update(messages)
        .set({ sequence: (last?.sequence ?? 0) + 1, createdAt: endedAt })
        .where(eq(messages.id, saved.messageId));
      await tx
        .update(conversations)
        .set({ updatedAt: endedAt, lastCompletedAt: endedAt })
        .where(
          and(
            eq(conversations.id, scope.conversationId),
            eq(conversations.tenantId, scope.tenantId),
          ),
        );
      await recordGatewayChange(tx, scope.tenantId, {
        resource: 'conversations',
        action: 'updated',
        id: scope.conversationId,
        agentId: scope.agentId,
      });
    }
    return Boolean(saved);
  });
}

export async function storeCallSummary(scope: CallScope, summary: string | null) {
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(liveCalls)
      .set({ summary, summaryReady: true })
      .where(callScope(scope))
      .returning({ id: liveCalls.id });
    if (updated)
      await recordGatewayChange(tx, scope.tenantId, {
        resource: 'conversations',
        action: 'updated',
        id: scope.conversationId,
        agentId: scope.agentId,
      });
  });
}

/** Completed voice context is reference material, never a fresh authorization. */
export async function recentCallContext(scope: ConversationScope) {
  const [last] = await db
    .select({
      text: sql<string>`coalesce(${liveCalls.summary}, right(${liveCalls.transcript}, 4000))`,
    })
    .from(liveCalls)
    .where(
      and(
        eq(liveCalls.tenantId, scope.tenantId),
        eq(liveCalls.agentId, scope.agentId),
        eq(liveCalls.conversationId, scope.conversationId),
        sql`${liveCalls.endedAt} IS NOT NULL`,
      ),
    )
    .orderBy(sql`${liveCalls.endedAt} DESC`)
    .limit(1);
  return last?.text ?? '';
}
