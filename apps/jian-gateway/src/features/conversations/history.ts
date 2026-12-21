/**
 * Saved agent conversation history, title suggestions, and usage summaries.
 *
 * The HTTP adapter calls these operations, while the turn state coordinator writes the
 * same conversation, message, and run rows. Every read and mutation includes tenant and
 * agent scope. Conversation-row locks serialize archive/delete with turn admission, so
 * an owner cannot remove a conversation after a run has started.
 *
 * Reads enforce row-count and serialized-size limits. Mutations that conflict with an
 * active turn check run state under the conversation lock, preventing a concurrent turn
 * from slipping between the check and the write.
 */
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type JianDatabase, type JianTransaction } from '#gateway/database/default.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import { conversationSources } from '#gateway/features/conversations/protocol.js';
import {
  ConversationTitleGenerationError,
  ConversationTitleUnavailableError,
  cleanSuggestedTitle,
  conversationTitlePrompt,
  MAX_CONVERSATION_TITLE_LENGTH,
} from '#gateway/features/conversations/titles.js';
import {
  type SavedToolCall,
  toolHistoryParts,
} from '#gateway/features/conversations/tool-steps.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { generateTitle } from '#gateway/features/inference/runner.js';
import { chatModelProviders } from '#gateway/features/providers/accounts.js';
import * as log from '#gateway/logger.js';
import {
  agents,
  type ConversationSources,
  conversationMedia,
  conversationMessages,
  conversationRunEvents,
  conversationRuns,
  conversations,
  conversationToolCalls,
  liveCalls,
} from '#gateway/schema.js';

const maxConversationCount = 100;
const maxConversationMessages = 100;
const maxHistoryBytes = 25_000_000;
const contextBreakdownSchema = z.object({
  conversation: z.number().int().nonnegative(),
  tools: z.number().int().nonnegative(),
  skills: z.number().int().nonnegative(),
  memories: z.number().int().nonnegative().default(0),
  instructions: z.number().int().nonnegative(),
  other: z.number().int().nonnegative(),
});
const persistedContextUsageSchema = z.object({
  contextInputTokens: z.number().int().nonnegative(),
  contextBreakdown: contextBreakdownSchema.optional(),
});

/**
 * Choose the page before reading large JSON payloads into the Gateway. Postgres
 * estimates the serialized content and tool frames. Keep one row even when its
 * estimate exceeds the budget so the caller can always paginate further.
 */
async function historyPageIds(
  db: JianDatabase,
  tenantId: string,
  conversationId: string,
  beforeSequence: number | undefined,
  limit = maxConversationMessages,
) {
  const messages = conversationMessages;
  const tools = conversationToolCalls;
  const rows = await db
    .select({
      id: messages.id,
      bytes: sql<number>`
        octet_length(coalesce(${messages.parts}::text, to_json(${messages.text})::text, ''))
        + coalesce((
          select sum(octet_length(${tools.input}::text)
            + coalesce(octet_length(${tools.output}::text), 0) + 512)
          from ${tools} where ${tools.draftId} = ${messages.id}
        ), 0)
      `.mapWith(Number),
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.conversationId, conversationId),
        beforeSequence === undefined ? undefined : lt(messages.sequence, beforeSequence),
        sql`NOT EXISTS (
          SELECT 1 FROM ${liveCalls} WHERE ${liveCalls.messageId} = ${messages.id}
          AND ${liveCalls.endedAt} IS NULL
          AND ${liveCalls.heartbeatAt} > clock_timestamp() - interval '25 seconds'
        )`,
      ),
    )
    .orderBy(desc(messages.sequence))
    .limit(limit);

  const ids: string[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (ids.length && bytes + row.bytes > maxHistoryBytes) break;
    bytes += row.bytes;
    ids.push(row.id);
  }
  return ids;
}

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
  activeTool?: { name: string; target?: string };
  contextUsage?: {
    provider: string;
    accountId: string;
    modelId: string;
    used: number;
    breakdown?: {
      conversation: number;
      tools: number;
      skills: number;
      memories: number;
      instructions: number;
      other: number;
    };
  };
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

export async function listConversations(
  db: JianDatabase,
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
      channel: conversations.channel,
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
          id: conversationRuns.id,
          conversationId: conversationRuns.conversationId,
          status: conversationRuns.status,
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
  const contextRows = conversationIds.length
    ? await db
        .selectDistinctOn([conversationRuns.conversationId], {
          runId: conversationRuns.id,
          conversationId: conversationRuns.conversationId,
          provider: conversationRuns.provider,
          accountId: conversationRuns.accountId,
          modelId: conversationRuns.modelId,
          event: conversationRunEvents.event,
        })
        .from(conversationRunEvents)
        .innerJoin(conversationRuns, eq(conversationRuns.id, conversationRunEvents.runId))
        .where(
          and(
            eq(conversationRuns.tenantId, tenantId),
            eq(conversationRuns.agentId, agentId),
            inArray(conversationRuns.conversationId, conversationIds),
            sql`${conversationRunEvents.event}->>'type' = 'usage'`,
            sql`${conversationRunEvents.event}#>>'{usage,contextInputTokens}' IS NOT NULL`,
          ),
        )
        .orderBy(
          conversationRuns.conversationId,
          desc(conversationRuns.createdAt),
          desc(conversationRuns.id),
          desc(conversationRunEvents.sequence),
        )
    : [];
  const contextRunIds = contextRows.map(({ runId }) => runId);
  const contextBreakdownRows = contextRunIds.length
    ? await db
        .selectDistinctOn([conversationRunEvents.runId], {
          runId: conversationRunEvents.runId,
          event: conversationRunEvents.event,
        })
        .from(conversationRunEvents)
        .where(
          and(
            inArray(conversationRunEvents.runId, contextRunIds),
            sql`${conversationRunEvents.event}->>'type' = 'usage'`,
            sql`${conversationRunEvents.event}#>'{usage,contextBreakdown}' IS NOT NULL`,
          ),
        )
        .orderBy(conversationRunEvents.runId, desc(conversationRunEvents.sequence))
    : [];
  const contextBreakdownByRun = new Map(
    contextBreakdownRows.flatMap(({ runId, event }) => {
      const parsed = persistedContextUsageSchema.safeParse(event.usage);
      return parsed.success && parsed.data.contextBreakdown
        ? [[runId, parsed.data.contextBreakdown] as const]
        : [];
    }),
  );
  const contextUsageByConversation = new Map(
    contextRows.flatMap(({ runId, conversationId, provider, accountId, modelId, event }) => {
      const parsed = persistedContextUsageSchema.safeParse(event.usage);
      if (!parsed.success) return [];
      const breakdown = parsed.data.contextBreakdown ?? contextBreakdownByRun.get(runId);
      return [
        [
          conversationId,
          {
            provider,
            accountId,
            modelId,
            used: parsed.data.contextInputTokens,
            ...(breakdown ? { breakdown } : {}),
          },
        ] as const,
      ];
    }),
  );
  const runByConversation = new Map(latestRuns.map((run) => [run.conversationId, run]));
  const runningIds = latestRuns.filter(({ status }) => status === 'running').map(({ id }) => id);
  const activeTools = await runningTools(db, runningIds);

  return rows.map((row) => {
    const savedSources = conversationSources.safeParse(row.sources);
    const run = runByConversation.get(row.id);
    const activeTool = run && activeTools.get(run.id);
    return {
      id: row.id,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      archived: row.archivedAt !== null,
      ...(row.channel ? { channel: row.channel } : {}),
      ...(savedSources.success ? { sources: savedSources.data } : {}),
      ...(row.lastCompletedAt ? { lastCompletedAt: row.lastCompletedAt.toISOString() } : {}),
      status: run ? listStatus(run.status) : 'idle',
      ...(activeTool ? { activeTool } : {}),
      ...(contextUsageByConversation.has(row.id)
        ? { contextUsage: contextUsageByConversation.get(row.id) }
        : {}),
    };
  });
}

/** Return a bounded label from the caller's running jobs without reading their full tool inputs. */
async function runningTools(db: JianDatabase, runIds: string[]) {
  const calls = conversationToolCalls;
  const rows = runIds.length
    ? await db
        .select({
          runId: calls.runId,
          name: calls.name,
          target: sql<string | null>`left(case ${calls.name}
            when 'web_search' then ${calls.input}->>'query'
            when 'read_file' then ${calls.input}#>>'{paths,0}'
            when 'write_file' then ${calls.input}->>'path'
            when 'edit_file' then ${calls.input}#>>'{files,0,path}'
          end, 240)`,
        })
        .from(calls)
        .where(and(inArray(calls.runId, runIds), eq(calls.status, 'running')))
    : [];
  return new Map(
    rows.map(({ runId, name, target }) => [runId, { name, target: target ?? undefined }]),
  );
}

export async function readConversation(
  db: JianDatabase,
  tenantId: string,
  agentId: string,
  conversationId: string,
  before?: string,
  limit = maxConversationMessages,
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

  const pageIds = await historyPageIds(db, tenantId, conversationId, beforeSequence, limit);
  if (!pageIds.length) return [];

  const rows = await db
    .select({
      id: conversationMessages.id,
      role: conversationMessages.role,
      text: conversationMessages.text,
      parts: conversationMessages.parts,
      createdAt: conversationMessages.createdAt,
      inProgress: conversationMessages.inProgress,
      liveDelegated: conversationMessages.liveDelegated,
      liveCallId: liveCalls.id,
      liveCallSummary: liveCalls.summary,
      // If the Gateway stopped during synthesis, show the completed call without its recap.
      liveCallSummaryReady: sql<boolean>`${liveCalls.summaryReady}
        OR ${liveCalls.endedAt} IS NULL
        OR ${liveCalls.endedAt} < clock_timestamp() - interval '45 seconds'`,
      liveCallDuration: sql<number>`greatest(0, extract(epoch from
        (coalesce(${liveCalls.endedAt}, ${liveCalls.heartbeatAt}) - ${liveCalls.startedAt})
      ) * 1000)::integer`.mapWith(Number),
      sequence: conversationMessages.sequence,
    })
    .from(conversationMessages)
    .leftJoin(liveCalls, eq(liveCalls.messageId, conversationMessages.id))
    .where(
      and(
        eq(conversationMessages.tenantId, tenantId),
        eq(conversationMessages.conversationId, conversationId),
        inArray(conversationMessages.id, pageIds),
      ),
    )
    .orderBy(desc(conversationMessages.sequence));

  const drafts = rows
    .filter(({ role, text }) => role === 'assistant' && text !== null)
    .map(({ id }) => id);
  const toolCalls = drafts.length
    ? await db
        .select()
        .from(conversationToolCalls)
        .where(inArray(conversationToolCalls.draftId, drafts))
        .orderBy(asc(conversationToolCalls.step), asc(conversationToolCalls.position))
    : [];
  const callsByDraft = new Map<string, SavedToolCall[]>();
  for (const call of toolCalls) {
    const group = callsByDraft.get(call.draftId);
    if (group) group.push(call);
    else callsByDraft.set(call.draftId, [call]);
  }

  const userMessageIds = rows.filter(({ role }) => role === 'user').map(({ id }) => id);
  const attachmentRows = userMessageIds.length
    ? await db
        .select({
          messageId: conversationMedia.messageId,
          partIndex: conversationMedia.partIndex,
          attachmentId: conversationMedia.id,
        })
        .from(conversationMedia)
        .where(
          and(
            eq(conversationMedia.tenantId, tenantId),
            eq(conversationMedia.agentId, agentId),
            eq(conversationMedia.conversationId, conversationId),
            eq(conversationMedia.origin, 'received'),
            inArray(conversationMedia.messageId, userMessageIds),
          ),
        )
    : [];
  const attachmentIds = new Map(
    attachmentRows.map(({ messageId, partIndex, attachmentId }) => [
      `${messageId}:${partIndex}`,
      attachmentId,
    ]),
  );

  const page: ConversationMessage[] = [];
  let bytes = 0;
  for (const row of rows) {
    const calls = callsByDraft.get(row.id);
    const content = calls
      ? toolHistoryParts(row.text ?? '', calls)
      : (presentAttachmentIds(row.parts, row.id, attachmentIds) ?? row.text ?? '');
    const contentBytes = Buffer.byteLength(
      typeof content === 'string' ? content : (JSON.stringify(content) ?? ''),
      'utf8',
    );
    if (page.length && bytes + contentBytes > maxHistoryBytes) break;
    bytes += contentBytes;
    page.push({
      id: row.id,
      role: row.role,
      content,
      createdAt: row.createdAt.toISOString(),
      ...(row.inProgress ? { inProgress: true } : {}),
      ...(row.liveDelegated ? { liveDelegated: true } : {}),
      ...(row.liveCallId
        ? {
            liveCall: {
              durationMs: row.liveCallDuration,
              ...(row.liveCallSummaryReady ? { summary: row.liveCallSummary } : {}),
            },
          }
        : {}),
    });
  }

  return page.reverse();
}

function presentAttachmentIds(
  parts: unknown,
  messageId: string,
  attachmentIds: ReadonlyMap<string, string>,
) {
  if (!Array.isArray(parts)) return parts;

  return parts.map((part, partIndex) => {
    if (!part || typeof part !== 'object' || !('type' in part)) return part;
    if (part.type !== 'image' && part.type !== 'file') return part;
    const attachmentId = attachmentIds.get(`${messageId}:${partIndex}`);
    return attachmentId ? { ...part, attachmentId } : part;
  });
}

export async function updateConversation(
  db: JianDatabase,
  {
    tenantId,
    agentId,
    conversationId,
    changes,
  }: ConversationScope & { changes: ConversationChanges },
): Promise<void> {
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

export async function deleteConversation(
  db: JianDatabase,
  { tenantId, agentId, conversationId }: ConversationScope,
): Promise<void> {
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

export async function suggestConversationTitle(
  tenantId: string,
  agentId: string,
  conversationId: string,
) {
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
  if (!prompt) throw new ConversationTitleUnavailableError();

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
    candidate = await generateTitle({
      tenantId,
      provider: chatModelProviders.parse(model.provider),
      accountId: model.accountId,
      modelId: model.modelId,
      messages: [{ role: 'user', content: prompt }],
    });
  } catch {
    throw new ConversationTitleGenerationError();
  }

  const title = cleanSuggestedTitle(candidate);
  if (!title) throw new ConversationTitleGenerationError();
  return title;
}

export async function readConversationUsage(
  db: JianDatabase,
  tenantId: string,
  days: number,
  agentId?: string,
) {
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
): ConversationSummary['status'] {
  if (status === 'running') return 'running';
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
  if (run) return true;
  const [call] = await tx
    .select({ id: liveCalls.id })
    .from(liveCalls)
    .where(
      and(
        eq(liveCalls.tenantId, scope.tenantId),
        eq(liveCalls.agentId, scope.agentId),
        eq(liveCalls.conversationId, scope.conversationId),
        isNull(liveCalls.endedAt),
        gt(liveCalls.heartbeatAt, sql`clock_timestamp() - interval '25 seconds'`),
      ),
    )
    .limit(1);
  return Boolean(call);
}
