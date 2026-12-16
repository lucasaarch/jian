import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { AgentScope } from '#gateway/core/channels/channel.js';
import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import type { BrowserReply, DesktopBrowser } from '#gateway/core/runtime/browser-tools.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { channelBrowserRequests as requests } from '#gateway/platform/database/schema.js';

const scopeOf = ({ tenantId, agentId, conversationId }: ConversationScope) =>
  and(
    eq(requests.tenantId, tenantId),
    eq(requests.profileId, agentId),
    eq(requests.sessionId, conversationId),
  );

// A channel has no initiating desktop stream. The active Inspector can claim each action
// once, even when the channel worker and the desktop are connected to different replicas.
export function channelBrowser(
  db: LegacyJianDatabase,
  scope: AgentScope,
  signal?: AbortSignal,
): DesktopBrowser {
  return async (conversationId, command) => {
    signal?.throwIfAborted();
    const id = randomUUID();
    const until = Date.now() + 25000;
    const where = and(scopeOf({ ...scope, conversationId }), eq(requests.id, id));
    await db.insert(requests).values({
      id,
      tenantId: scope.tenantId,
      profileId: scope.agentId,
      sessionId: conversationId,
      command,
      expiresAt: new Date(until),
    });
    try {
      while (Date.now() < until) {
        await delay(350, undefined, { signal });
        const [row] = await db.select({ reply: requests.reply }).from(requests).where(where);
        if (!row) break;
        if (row.reply) return row.reply;
      }
      return {
        error:
          'Open this conversation in Jian Desktop. The browser did not confirm the outcome. Inspect the page before retrying.',
      };
    } finally {
      await db.delete(requests).where(where);
    }
  };
}

export async function claimBrowser(db: LegacyJianDatabase, scope: ConversationScope) {
  const where = and(
    scopeOf(scope),
    eq(requests.claimed, false),
    gt(requests.expiresAt, sql`now()`),
  );
  const pending = db.select({ id: requests.id }).from(requests).where(where).limit(1);
  const [row] = await db
    .update(requests)
    .set({ claimed: true })
    .where(and(where, eq(requests.id, pending)))
    .returning({
      requestId: requests.id,
      conversationId: requests.sessionId,
      command: requests.command,
    });
  return row ? { type: 'browser-request' as const, ...row } : null;
}

export async function answerBrowser(
  db: LegacyJianDatabase,
  scope: ConversationScope,
  id: string,
  reply: BrowserReply,
) {
  const [row] = await db
    .update(requests)
    .set({ reply })
    .where(
      and(
        scopeOf(scope),
        eq(requests.id, id),
        eq(requests.claimed, true),
        isNull(requests.reply),
        gt(requests.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: requests.id });
  return Boolean(row);
}

export async function clearExpiredBrowserRequests(db: LegacyJianDatabase) {
  await db.delete(requests).where(lt(requests.expiresAt, sql`now()`));
}
