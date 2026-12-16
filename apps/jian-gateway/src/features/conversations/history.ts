/**
 * Saved agent conversation history, title suggestions, and usage summaries.
 *
 * The HTTP adapter calls these operations, while the turn state coordinator writes the
 * same conversation, message, and run rows. Every read and mutation includes tenant and
 * agent scope. Conversation-row locks serialize archive/delete with turn admission, so
 * an owner cannot remove a conversation after a run has started.
 */
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { JianDatabase, JianTransaction } from '#gateway/database.js';
import { AgentNotFoundError } from '#gateway/features/agents.js';
import { conversationSources } from '#gateway/features/conversations/protocol.js';
import {
  ConversationTitleGenerationError,
  type ConversationTitleSuggester,
  ConversationTitleUnavailableError,
  cleanSuggestedTitle,
  conversationTitlePrompt,
  MAX_CONVERSATION_TITLE_LENGTH,
} from '#gateway/features/conversations/titles.js';
import { recordGatewayChange } from '#gateway/features/events.js';
import * as log from '#gateway/logger.js';
import {
  agents,
  type ConversationSources,
  conversationMessages,
  conversationRuns,
  conversations,
} from '#gateway/schema.js';

const maxConversationCount = 100;
const maxConversationMessages = 100;
const maxHistoryBytes = 25_000_000;

export class ConversationNotFoundError extends Error {
  constructor() {
    super('Conversation not found.');
    this.name = 'ConversationNotFoundError';
  }
}

export class ConversationBusyError extends Error {
  constructor() {
    super('This conversation already has a running turn.');
    this.name = 'ConversationBusyError';
  }
}

export interface ConversationChanges {
  title?: string;
  archived?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string | null;
  createdAt: string;
  archived: boolean;
  channel?: 'whatsapp' | 'telegram';
  sources?: ConversationSources;
  lastCompletedAt?: string;
  status: 'idle' | 'running' | 'done' | 'pending';
}

export interface ConversationMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: unknown;
  createdAt: string;
  receivedAudio?: { id: string; mediaType: string };
  liveDelegated?: boolean;
  inProgress?: boolean;
  liveCall?: { durationMs: number; summary?: string | null };
}

type ConversationScope = { tenantId: string; agentId: string; conversationId: string };

/** Build the data operations used by HTTP and the local Gateway composition. */
export function createConversations(
  db: JianDatabase,
  { suggestTitle }: { suggestTitle?: ConversationTitleSuggester } = {},
) {
  async function list(
    tenantId: string,
    agentId: string,
    includeArchived = false,
  ): Promise<ConversationSummary[]> {
    await requireAgent(db, tenantId, agentId);

    const rows = await db
      .select({
        id: conversations.id,
        title: conversations.title,
        createdAt: conversations.createdAt,
        archivedAt: conversations.archivedAt,
        sources: conversations.sources,
        lastCompletedAt: conversations.lastCompletedAt,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.agentId, agentId),
          includeArchived ? undefined : isNull(conversations.archivedAt),
        ),
      )
      .orderBy(
        desc(
          sql`greatest(${conversations.createdAt}, coalesce(${conversations.lastCompletedAt}, ${conversations.createdAt}))`,
        ),
        desc(conversations.id),
      )
      .limit(maxConversationCount);

    const conversationIds = rows.map(({ id }) => id);
    const latestRuns = conversationIds.length
      ? await db
          .selectDistinctOn([conversationRuns.conversationId], {
            conversationId: conversationRuns.conversationId,
            status: conversationRuns.status,
            leaseUntil: conversationRuns.leaseUntil,
          })
          .from(conversationRuns)
          .where(
            and(
              eq(conversationRuns.tenantId, tenantId),
              eq(conversationRuns.agentId, agentId),
              inArray(conversationRuns.conversationId, conversationIds),
            ),
          )
          .orderBy(
            conversationRuns.conversationId,
            desc(conversationRuns.createdAt),
            desc(conversationRuns.id),
          )
      : [];
    const statusByConversation = new Map(
      latestRuns.map((run) => [run.conversationId, listStatus(run.status, run.leaseUntil)]),
    );

    return rows.map((row) => {
      const savedSources = conversationSources.safeParse(row.sources);
      return {
        id: row.id,
        title: row.title,
        createdAt: row.createdAt.toISOString(),
        archived: row.archivedAt !== null,
        ...(savedSources.success ? { sources: savedSources.data } : {}),
        ...(row.lastCompletedAt ? { lastCompletedAt: row.lastCompletedAt.toISOString() } : {}),
        status: statusByConversation.get(row.id) ?? 'idle',
      };
    });
  }

  async function read(
    tenantId: string,
    agentId: string,
    conversationId: string,
    before?: string,
  ): Promise<ConversationMessage[] | null> {
    await requireAgent(db, tenantId, agentId);
    const scope = conversationScope(tenantId, agentId, conversationId);
    const [conversation] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(scope)
      .limit(1);
    if (!conversation) return null;

    let beforeSequence: number | undefined;
    if (before) {
      const [cursor] = await db
        .select({ sequence: conversationMessages.sequence })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.tenantId, tenantId),
            eq(conversationMessages.conversationId, conversationId),
            eq(conversationMessages.id, before),
          ),
        )
        .limit(1);
      // Keep the old cursor behavior: a missing cursor in an existing conversation reads no page.
      if (!cursor) return [];
      beforeSequence = cursor.sequence;
    }

    const rows = await db
      .select({
        id: conversationMessages.id,
        role: conversationMessages.role,
        text: conversationMessages.text,
        parts: conversationMessages.parts,
        createdAt: conversationMessages.createdAt,
        inProgress: conversationMessages.inProgress,
        sequence: conversationMessages.sequence,
      })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.tenantId, tenantId),
          eq(conversationMessages.conversationId, conversationId),
          beforeSequence === undefined
            ? undefined
            : lt(conversationMessages.sequence, beforeSequence),
        ),
      )
      .orderBy(desc(conversationMessages.sequence))
      .limit(maxConversationMessages);

    const page: ConversationMessage[] = [];
    let bytes = 0;
    for (const row of rows) {
      const content = row.parts ?? row.text ?? '';
      const contentBytes = Buffer.byteLength(
        typeof content === 'string' ? content : (JSON.stringify(content) ?? ''),
        'utf8',
      );
      if (bytes + contentBytes > maxHistoryBytes) break;
      bytes += contentBytes;
      page.push({
        id: row.id,
        role: row.role,
        content,
        createdAt: row.createdAt.toISOString(),
        ...(row.inProgress ? { inProgress: true } : {}),
      });
    }

    return page.reverse();
  }

  async function update({
    tenantId,
    agentId,
    conversationId,
    changes,
  }: ConversationScope & { changes: ConversationChanges }): Promise<void> {
    await requireAgent(db, tenantId, agentId);
    if (changes.title === undefined && changes.archived === undefined) {
      throw new InvalidConversationError('Provide a title or archive state.');
    }
    if (changes.title !== undefined) validateTitle(changes.title);

    await db.transaction(async (tx) => {
      const scope = conversationScope(tenantId, agentId, conversationId);
      const [current] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(scope)
        .for('update');
      if (!current) throw new ConversationNotFoundError();

      if (
        changes.archived === true &&
        (await hasRunningTurn(tx, { tenantId, agentId, conversationId }))
      ) {
        throw new ConversationBusyError();
      }

      const [updated] = await tx
        .update(conversations)
        .set({
          ...(changes.title !== undefined ? { title: changes.title } : {}),
          ...(changes.archived !== undefined
            ? { archivedAt: changes.archived ? new Date() : null }
            : {}),
          updatedAt: new Date(),
        })
        .where(scope)
        .returning({ id: conversations.id });
      if (!updated) throw new ConversationNotFoundError();

      await recordGatewayChange(tx, tenantId, {
        resource: 'conversations',
        action: 'updated',
        id: conversationId,
        agentId,
      });
    });
  }

  async function remove({ tenantId, agentId, conversationId }: ConversationScope): Promise<void> {
    await requireAgent(db, tenantId, agentId);
    await db.transaction(async (tx) => {
      const scope = conversationScope(tenantId, agentId, conversationId);
      const [current] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(scope)
        .for('update');
      if (!current) throw new ConversationNotFoundError();
      if (await hasRunningTurn(tx, { tenantId, agentId, conversationId })) {
        throw new ConversationBusyError();
      }

      const [deleted] = await tx
        .delete(conversations)
        .where(scope)
        .returning({ id: conversations.id });
      if (!deleted) throw new ConversationNotFoundError();

      await recordGatewayChange(tx, tenantId, {
        resource: 'conversations',
        action: 'deleted',
        id: conversationId,
        agentId,
      });
    });
    log.info('Conversation deleted', { conversationId, agentId });
  }

  async function suggest(tenantId: string, agentId: string, conversationId: string) {
    await requireAgent(db, tenantId, agentId);
    const scope = conversationScope(tenantId, agentId, conversationId);
    const [conversation] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(scope)
      .limit(1);
    if (!conversation) throw new ConversationNotFoundError();

    const [firstMessage] = await db
      .select({ text: conversationMessages.text, parts: conversationMessages.parts })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.tenantId, tenantId),
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.role, 'user'),
        ),
      )
      .orderBy(asc(conversationMessages.sequence))
      .limit(1);
    const prompt = conversationTitlePrompt(firstMessage?.parts ?? firstMessage?.text ?? null);
    if (!prompt || !suggestTitle) throw new ConversationTitleUnavailableError();

    const [model] = await db
      .select({
        provider: conversationRuns.provider,
        accountId: conversationRuns.accountId,
        modelId: conversationRuns.modelId,
      })
      .from(conversationRuns)
      .where(runScope(tenantId, agentId, conversationId))
      .orderBy(asc(conversationRuns.createdAt), asc(conversationRuns.id))
      .limit(1);
    if (!model) throw new ConversationTitleUnavailableError();

    let candidate: string;
    try {
      candidate = await suggestTitle({
        tenantId,
        agentId,
        conversationId,
        provider: model.provider,
        accountId: model.accountId,
        modelId: model.modelId,
        prompt,
      });
    } catch {
      throw new ConversationTitleGenerationError();
    }

    const title = cleanSuggestedTitle(candidate);
    if (!title) throw new ConversationTitleGenerationError();
    return title;
  }

  async function usage(tenantId: string, days: number, agentId?: string) {
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new InvalidConversationError('days must be between 1 and 365.');
    }
    if (agentId) await requireAgent(db, tenantId, agentId);

    const since = new Date(Date.now() - days * 24 * 60 * 60_000);
    const rows = await db
      .select({
        provider: conversationRuns.provider,
        modelId: conversationRuns.modelId,
        calls: count(),
        inputTokens: sql<number>`coalesce(sum(${conversationRuns.inputTokens}), 0)::double precision`,
        outputTokens: sql<number>`coalesce(sum(${conversationRuns.outputTokens}), 0)::double precision`,
        cachedInputTokens: sql<number>`coalesce(sum(${conversationRuns.cachedInputTokens}), 0)::double precision`,
        estimatedCostUsd: sql<number>`coalesce(sum(${conversationRuns.costUsd}), 0)::double precision`,
        unpricedCalls: sql<number>`count(*) filter (where ${conversationRuns.costUsd} is null)::int`,
      })
      .from(conversationRuns)
      .where(
        and(
          eq(conversationRuns.tenantId, tenantId),
          eq(conversationRuns.status, 'completed'),
          gte(conversationRuns.createdAt, since),
          agentId ? eq(conversationRuns.agentId, agentId) : undefined,
        ),
      )
      .groupBy(conversationRuns.provider, conversationRuns.modelId)
      .orderBy(asc(conversationRuns.provider), asc(conversationRuns.modelId));

    return rows.map((row) => ({
      provider: row.provider,
      modelId: row.modelId,
      calls: row.calls,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedInputTokens: row.cachedInputTokens,
      estimatedCostUsd:
        row.unpricedCalls > 0 && row.estimatedCostUsd === 0 ? null : row.estimatedCostUsd,
      unpricedCalls: row.unpricedCalls,
    }));
  }

  return { list, read, update, remove, suggest, usage };
}

export type Conversations = ReturnType<typeof createConversations>;

export class InvalidConversationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidConversationError';
  }
}

function validateTitle(title: string): void {
  const normalized = title.trim();
  if (!normalized || normalized.length > MAX_CONVERSATION_TITLE_LENGTH) {
    throw new InvalidConversationError('A conversation title must be 1 to 120 characters.');
  }
}

function listStatus(
  status: (typeof conversationRuns.$inferSelect)['status'],
  leaseUntil: Date,
): ConversationSummary['status'] {
  if (status === 'running' && leaseUntil.getTime() >= Date.now()) return 'running';
  if (status === 'completed') return 'done';
  return 'idle';
}

async function requireAgent(db: JianDatabase, tenantId: string, agentId: string): Promise<void> {
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)))
    .limit(1);
  if (!agent) throw new AgentNotFoundError();
}

function conversationScope(tenantId: string, agentId: string, conversationId: string) {
  return and(
    eq(conversations.tenantId, tenantId),
    eq(conversations.agentId, agentId),
    eq(conversations.id, conversationId),
  );
}

function runScope(tenantId: string, agentId: string, conversationId: string) {
  return and(
    eq(conversationRuns.tenantId, tenantId),
    eq(conversationRuns.agentId, agentId),
    eq(conversationRuns.conversationId, conversationId),
  );
}

async function hasRunningTurn(tx: JianTransaction, scope: ConversationScope) {
  const [run] = await tx
    .select({ id: conversationRuns.id })
    .from(conversationRuns)
    .where(
      and(
        runScope(scope.tenantId, scope.agentId, scope.conversationId),
        eq(conversationRuns.status, 'running'),
        gt(conversationRuns.leaseUntil, sql`clock_timestamp()`),
      ),
    )
    .limit(1);
  return Boolean(run);
}
