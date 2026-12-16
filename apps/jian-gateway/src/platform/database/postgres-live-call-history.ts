import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import { LlmConversationNotFoundError } from '#gateway/core/llm/conversation-ports.js';
import type { LiveCallHistory, LiveMessageContent } from '#gateway/core/media/live-call-history.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { agents, messages, sessions } from '#gateway/platform/database/schema.js';

export class PostgresLiveCallHistory implements LiveCallHistory {
  constructor(private readonly deps: { database: { db: LegacyJianDatabase } }) {}

  async open(tenantId: string, agentId: string) {
    return this.deps.database.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)))
        .for('key share');
      if (!agent) throw new LlmConversationNotFoundError();
      const id = randomUUID();
      await tx
        .insert(sessions)
        .values({ tenantId, id, profileId: agentId, title: 'Live call', channel: 'llm' });
      return id;
    });
  }

  async saveMessage(
    scope: ConversationScope,
    id: string,
    content: LiveMessageContent,
    delegated: boolean,
  ) {
    const { tenantId, agentId, conversationId } = scope;
    const envelope = JSON.stringify({
      version: 1,
      message: { role: 'user', content },
      liveDelegated: delegated,
    });
    return this.deps.database.db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.tenantId, tenantId),
            eq(sessions.profileId, agentId),
            eq(sessions.id, conversationId),
            eq(sessions.channel, 'llm'),
            isNull(sessions.archivedAt),
          ),
        )
        .for('update');
      if (!session) throw new LlmConversationNotFoundError();
      const [created] = await tx
        .insert(messages)
        .values({
          tenantId,
          profileId: agentId,
          sessionId: conversationId,
          id,
          role: 'user',
          purpose: 'live-message',
          content: envelope,
        })
        .onConflictDoNothing({ target: messages.id })
        .returning({ id: messages.id });
      if (!created) {
        const [previous] = await tx
          .select({ content: messages.content })
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.sessionId, conversationId),
              eq(messages.id, id),
              eq(messages.purpose, 'live-message'),
            ),
          );
        if (previous?.content !== envelope)
          throw new InvalidChatRequestError('This live message ID is already in use.');
        return false;
      }
      await tx.execute(changed(scope));
      return true;
    });
  }

  async save(scope: ConversationScope, transcript: string, durationMs: number) {
    const { tenantId, agentId, conversationId } = scope;
    return this.deps.database.db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.tenantId, tenantId),
            eq(sessions.profileId, agentId),
            eq(sessions.id, conversationId),
            eq(sessions.channel, 'llm'),
          ),
        )
        .for('update');
      if (!session) return;
      const id = randomUUID();
      await tx.insert(messages).values({
        tenantId,
        id,
        profileId: agentId,
        sessionId: conversationId,
        role: 'user',
        purpose: 'live-call',
        content: JSON.stringify({
          version: 1,
          message: {
            role: 'user',
            content: transcript ? `Live call transcript:\n${transcript}` : 'A live call ended.',
          },
          liveCall: { durationMs, ...(transcript ? {} : { summary: null }) },
        }),
      });
      await tx.execute(changed(scope));
      return id;
    });
  }

  async saveSummary(scope: ConversationScope, callId: string, summary: string | null) {
    await this.deps.database.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(messages)
        .set({
          content: sql`jsonb_set(${messages.content}::jsonb, '{liveCall,summary}', ${JSON.stringify(summary)}::jsonb)::text`,
        })
        .where(
          and(
            eq(messages.id, callId),
            eq(messages.tenantId, scope.tenantId),
            eq(messages.profileId, scope.agentId),
            eq(messages.sessionId, scope.conversationId),
            eq(messages.purpose, 'live-call'),
          ),
        )
        .returning({ id: messages.id });
      if (updated) await tx.execute(changed(scope));
    });
  }
}

function changed({ tenantId, agentId, conversationId }: ConversationScope) {
  return sql`select publish_gateway_change(${tenantId}, 'conversations', 'updated', ${conversationId}::uuid, ${agentId}::uuid)`;
}
