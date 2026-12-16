import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { savedChatSources } from '#gateway/core/llm/chat-sources.js';
import type {
  ContextCheckpoint,
  ConversationScope,
  ConversationTitleRepository,
  ConversationTitleSource,
  LiveCallRecap,
  LlmConversationMessage,
  LlmConversationRepository,
  LlmConversationSummary,
} from '#gateway/core/llm/conversation-ports.js';
import {
  LlmConversationArchivedError,
  LlmConversationBusyError,
  LlmRunResumeConflictError,
  NEW_THREAD_TITLE,
} from '#gateway/core/llm/conversation-ports.js';
import { pendingTitle } from '#gateway/core/llm/generate-conversation-title.js';
import type { ChatMessage, ChatUsage } from '#gateway/core/llm/ports.js';
import { chatProviderKinds } from '#gateway/core/providers/provider.js';
import { MAX_CHECKPOINT_BYTES } from '#gateway/core/runtime/context-checkpoint.js';
import type { RuntimeProgress } from '#gateway/core/runtime/run-progress.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import {
  agents,
  channels,
  contacts,
  mediaAssets,
  messages,
  runs,
  sessions,
} from '#gateway/platform/database/schema.js';

function storedMessage(message: ChatMessage): string {
  return JSON.stringify({ version: 1, message });
}

function parseMessage(
  value: string,
  role: 'user' | 'assistant',
): {
  message: ChatMessage;
  liveCall?: LiveCallRecap;
  liveDelegated?: boolean;
} {
  try {
    const parsed = JSON.parse(value) as {
      version?: number;
      message?: ChatMessage;
      liveCall?: LiveCallRecap;
      liveDelegated?: boolean;
    };
    if (parsed.version === 1 && parsed.message)
      return {
        message: parsed.message,
        liveCall: parsed.liveCall,
        liveDelegated: parsed.liveDelegated,
      };
  } catch {
    // Older chat rows store plain text.
  }
  return { message: { role, content: value } };
}

function readCheckpoint(
  summary: string | null,
  throughMessageId: string | null,
): ContextCheckpoint | undefined {
  if (!summary || !throughMessageId) return undefined;
  try {
    const data = JSON.parse(summary) as {
      kind?: unknown;
      version?: unknown;
      text?: unknown;
    } | null;
    if (
      data?.kind === 'jian-context-checkpoint' &&
      data.version === 1 &&
      typeof data.text === 'string' &&
      data.text.trim() &&
      Buffer.byteLength(data.text) <= MAX_CHECKPOINT_BYTES
    )
      return { throughMessageId, text: data.text };
  } catch {
    // Legacy sessions may have an unversioned summary.
  }
  return undefined;
}

const JOURNAL_KIND = 'jian-runtime';
const LEASE_MS = 180_000;
const conversationScope = (tenantId: string, agentId: string, conversationId?: string) =>
  and(
    eq(sessions.tenantId, tenantId),
    eq(sessions.profileId, agentId),
    eq(sessions.channel, 'llm'),
    conversationId ? eq(sessions.id, conversationId) : undefined,
  );
const activeRun = (tenantId: string, conversationId: string) =>
  and(
    eq(runs.tenantId, tenantId),
    eq(runs.sessionId, conversationId),
    eq(runs.status, 'running'),
    gte(runs.leaseUntil, Date.now()),
  );

function storedProgress(value: unknown): { hash: string; state?: RuntimeProgress } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const data = value as {
    kind?: unknown;
    version?: unknown;
    hash?: unknown;
    state?: RuntimeProgress;
  };
  if (data.kind !== JOURNAL_KIND || data.version !== 1 || typeof data.hash !== 'string')
    return undefined;
  return { hash: data.hash, state: data.state };
}

type ReplicaOwnership = { replicaId: string; owns(tenant: string): Promise<boolean> };

export class PostgresLlmConversationRepository
  implements LlmConversationRepository, ConversationTitleRepository
{
  constructor({
    database,
    shards,
  }: { database: { db: LegacyJianDatabase }; shards?: ReplicaOwnership }) {
    this.shards = shards;
    this.db = database.db;
  }

  private readonly db: LegacyJianDatabase;
  private readonly shards?: ReplicaOwnership;

  async startTurn(input: Parameters<LlmConversationRepository['startTurn']>[0]) {
    return this.db.transaction(async (tx) => {
      const origin = input.source === 'schedule' ? undefined : input.source;
      const [agent] = await tx
        .select({ version: agents.version })
        .from(agents)
        .where(and(eq(agents.tenantId, input.tenantId), eq(agents.id, input.agentId)))
        .limit(1);
      if (!agent) return null;

      if (input.request) {
        const scope = JSON.stringify([input.tenantId, input.agentId, input.request.id]);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
      }
      const requestHash = input.request
        ? createHash('sha256').update(input.request.fingerprintInput).digest('hex')
        : undefined;
      const [existing] = input.request
        ? await tx
            .select({ id: runs.id, sessionId: runs.sessionId })
            .from(runs)
            .innerJoin(
              sessions,
              and(eq(sessions.id, runs.sessionId), eq(sessions.tenantId, runs.tenantId)),
            )
            .where(
              and(
                eq(runs.tenantId, input.tenantId),
                eq(runs.profileId, input.agentId),
                eq(runs.requestKey, input.request.id),
                eq(sessions.channel, 'llm'),
              ),
            )
            .limit(1)
        : [];
      if (existing && input.conversationId && existing.sessionId !== input.conversationId)
        throw new LlmRunResumeConflictError();
      let sessionId = existing?.sessionId ?? input.conversationId;
      let sources = input.sources;
      let previousProgress: RuntimeProgress | undefined;
      let checkpoint: ContextCheckpoint | undefined;
      let checkpointSeq = 0;
      if (sessionId) {
        const [session] = await tx
          .select({
            id: sessions.id,
            archivedAt: sessions.archivedAt,
            workspace: sessions.workspace,
            summary: sessions.summary,
            throughMessageId: sessions.summarizedThroughId,
          })
          .from(sessions)
          .where(
            and(
              eq(sessions.tenantId, input.tenantId),
              eq(sessions.profileId, input.agentId),
              eq(sessions.id, sessionId),
              origin ? eq(sessions.origin, origin) : isNull(sessions.origin),
              eq(sessions.channel, 'llm'),
            ),
          )
          .limit(1)
          .for('update');
        if (!session) return null;
        sources = savedChatSources(session.workspace);
        if (session.archivedAt && !(origin === 'channel' && input.sender))
          throw new LlmConversationArchivedError();
        if (session.archivedAt)
          await tx
            .update(sessions)
            .set({ archivedAt: null })
            .where(conversationScope(input.tenantId, input.agentId, sessionId));
        const saved = readCheckpoint(session.summary, session.throughMessageId);
        if (saved) {
          const [cursor] = await tx
            .select({ seq: messages.seq })
            .from(messages)
            .where(
              and(
                eq(messages.id, saved.throughMessageId),
                eq(messages.tenantId, input.tenantId),
                eq(messages.profileId, input.agentId),
                eq(messages.sessionId, sessionId),
              ),
            )
            .limit(1);
          if (cursor) {
            checkpoint = saved;
            checkpointSeq = cursor.seq;
          }
        }
        const [running] = await tx
          .select({ id: runs.id, owner: runs.leaseOwner })
          .from(runs)
          .where(activeRun(input.tenantId, sessionId))
          .limit(1);
        if (running) {
          // Only a replay of this exact request can supersede a dead replica.
          // The fingerprint and agent version are checked below in this same
          // transaction. A rejected replay rolls back the entire handoff.
          const prior = running.owner?.match(/^replica:([a-f0-9-]{36}):[a-f0-9-]{36}$/)?.[1];
          if (
            !this.shards ||
            !prior ||
            prior === this.shards.replicaId ||
            existing?.id !== running.id ||
            !(await this.shards.owns(input.tenantId))
          )
            throw new LlmConversationBusyError();
        }
        await tx
          .update(runs)
          .set({ status: 'interrupted', updatedAt: new Date() })
          .where(
            and(
              eq(runs.tenantId, input.tenantId),
              eq(runs.sessionId, sessionId),
              eq(runs.status, 'running'),
            ),
          );
        if (existing) {
          const [run] = await tx
            .select({
              status: runs.status,
              version: runs.profileVersion,
              progress: runs.progress,
            })
            .from(runs)
            .where(and(eq(runs.tenantId, input.tenantId), eq(runs.id, existing.id)))
            .limit(1);
          const stored = storedProgress(run?.progress);
          if (
            !run ||
            (run.status !== 'failed' && run.status !== 'interrupted') ||
            run.version !== agent.version ||
            !stored ||
            stored.hash !== requestHash
          )
            throw new LlmRunResumeConflictError();
          const [latest] = await tx
            .select({ runId: messages.runId })
            .from(messages)
            .where(and(eq(messages.tenantId, input.tenantId), eq(messages.sessionId, sessionId)))
            .orderBy(desc(messages.seq))
            .limit(1);
          if (latest?.runId !== existing.id)
            throw new LlmRunResumeConflictError(
              'A newer turn has already started in this conversation.',
            );
          previousProgress = stored.state;
        }
      } else {
        sessionId = randomUUID();
        await tx.insert(sessions).values({
          tenantId: input.tenantId,
          id: sessionId,
          profileId: input.agentId,
          title: NEW_THREAD_TITLE,
          channel: 'llm',
          origin,
          protection: input.protection ?? 'auto',
          workspace: sources ? { chatSources: sources } : undefined,
        });
      }

      // Publish the thread before inference so the first turn can ask for review.
      if (origin === 'channel' && input.sender) {
        const sender = input.sender;
        const allowed = tx
          .select({ id: channels.id })
          .from(channels)
          .where(
            and(
              eq(channels.tenantId, input.tenantId),
              eq(channels.profileId, input.agentId),
              eq(channels.enabled, true),
              isNull(channels.revokedAt),
              eq(channels.type, sender.channel),
            ),
          );
        const [bound] = await tx
          .update(contacts)
          .set({ sessionId })
          .where(
            and(
              eq(contacts.tenantId, input.tenantId),
              eq(contacts.profileId, input.agentId),
              eq(contacts.id, sender.contactId),
              inArray(contacts.channelId, allowed),
              eq(contacts.status, 'approved'),
              eq(contacts.aiEnabled, true),
              eq(contacts.isOwner, sender.isOwner),
              eq(contacts.scope, sender.group ? 'group' : 'direct'),
              or(isNull(contacts.sessionId), eq(contacts.sessionId, sessionId)),
            ),
          )
          .returning({ id: contacts.id });
        if (!bound) throw new LlmConversationBusyError();
      }

      // Compute the cumulative budget in PostgreSQL before transferring large attachment rows.
      const historyBudget = input.historyBudget;
      const historyRows =
        (existing || input.conversationId) && historyBudget.bytes && historyBudget.messages
          ? await tx.execute<{
              id: string;
              role: 'user' | 'assistant';
              content: string;
              run_id: string;
              hit_boundary: boolean;
            }>(sql`
          WITH recent AS (
            SELECT m.id, m.role, m.content, m.seq, coalesce(m.run_id, m.id) as run_id
            FROM messages m LEFT JOIN runs r ON r.id = m.run_id AND r.tenant_id = m.tenant_id
            WHERE m.tenant_id = ${input.tenantId} AND m.session_id = ${sessionId}
              AND m.seq > ${checkpointSeq}
              AND m.purpose IS DISTINCT FROM 'live-delegation'
              AND (r.status = 'completed' OR m.purpose IN ('live-call', 'live-message'))
            ORDER BY m.seq DESC
            LIMIT ${historyBudget.messages + 1}
          ), sized AS (
            SELECT *, sum(octet_length(content)) OVER (ORDER BY seq DESC) AS bytes,
              row_number() OVER (ORDER BY seq DESC) AS position
            FROM recent
          ), boundary AS (
            SELECT run_id FROM sized WHERE bytes > ${historyBudget.bytes}
              OR position > ${historyBudget.messages} ORDER BY seq DESC LIMIT 1
          )
          SELECT id, role, content, run_id, EXISTS (SELECT 1 FROM boundary) AS hit_boundary FROM sized
          WHERE bytes <= ${historyBudget.bytes} AND position <= ${historyBudget.messages}
            AND NOT EXISTS (SELECT 1 FROM boundary WHERE boundary.run_id = sized.run_id)
          ORDER BY seq
        `)
          : undefined;

      const runId = existing?.id ?? randomUUID();
      // The unique attempt still fences late writes from the previous owner.
      const attemptId =
        this.shards && input.request
          ? `replica:${this.shards.replicaId}:${randomUUID()}`
          : randomUUID();
      const lease = { leaseOwner: attemptId, leaseUntil: Date.now() + LEASE_MS };
      if (existing) {
        await tx
          .update(runs)
          .set({
            ...lease,
            status: 'running',
            error: null,
            updatedAt: new Date(),
          })
          .where(and(eq(runs.tenantId, input.tenantId), eq(runs.id, runId)));
      } else {
        const requestKey = input.request?.id ?? randomUUID();
        const userInput = input.messages
          .filter((message) => message.role === 'user')
          .map((message) => message.content);
        const model = {
          provider: input.provider,
          ...(input.accountId ? { accountId: input.accountId } : {}),
          modelId: input.modelId,
        };
        await tx.insert(runs).values({
          ...lease,
          tenantId: input.tenantId,
          id: runId,
          profileId: input.agentId,
          sessionId,
          profileVersion: agent.version,
          requestKey,
          input: JSON.stringify(userInput),
          status: 'running',
          model,
          modelSelection:
            input.source === 'channel'
              ? { ...model, reasoningEffort: input.reasoningEffort, fast: input.fast }
              : model,
          ...(requestHash
            ? { progress: { kind: JOURNAL_KIND, version: 1, hash: requestHash } }
            : {}),
        });
        // Index attachments at admission so the agent can use them in this very turn.
        // WhatsApp speech is transcribed for the model, but a resend needs the original bytes.
        const attachments = input.originalAudio
          ? [input.originalAudio]
          : input.messages.flatMap((message) =>
              message.role === 'user' && Array.isArray(message.content)
                ? message.content.flatMap((part) =>
                    part.type === 'file' || part.type === 'image'
                      ? [{ ...part, voice: false, transcript: undefined }]
                      : [],
                  )
                : [],
            );
        if (attachments.length)
          await tx.insert(mediaAssets).values(
            attachments.map((file) => {
              const id = randomUUID();
              return {
                id,
                tenantId: input.tenantId,
                profileId: input.agentId,
                sessionId,
                runId,
                sourceKey: `received:${id}`,
                mimeType: file.mediaType,
                data: file.data,
                name: file.filename?.slice(0, 255) || 'Attachment',
                analysis: file.transcript,
                voice: file.voice,
                bytes: Buffer.byteLength(file.data, 'base64'),
              };
            }),
          );
        await tx.insert(messages).values(
          input.messages.map((message) => ({
            tenantId: input.tenantId,
            id: randomUUID(),
            profileId: input.agentId,
            sessionId,
            runId,
            role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: storedMessage(message),
            purpose: input.purpose ?? ('answer' as const),
          })),
        );
      }
      const history =
        historyRows?.rows.map((row) => ({
          id: row.id,
          run: row.run_id,
          message: parseMessage(row.content, row.role).message,
        })) ?? [];
      // A client tool result can be saved in the turn after its call.
      const historyComplete =
        history[0]?.message.role !== 'tool' && historyRows?.rows[0]?.hit_boundary === false;
      while (history[0]?.message.role === 'tool') history.shift();
      const historyRunLengths: number[] = [];
      const historyRunEnds: string[] = [];
      let lastRun: string | undefined;
      for (const row of history) {
        if (row.run === lastRun) {
          const index = historyRunLengths.length - 1;
          historyRunLengths[index] = (historyRunLengths[index] ?? 0) + 1;
          historyRunEnds[index] = row.id;
        } else {
          historyRunLengths.push(1);
          historyRunEnds.push(row.id);
          lastRun = row.run;
        }
      }
      return {
        conversationId: sessionId,
        newConversation: !existing && !input.conversationId,
        sources,
        runId,
        attemptId,
        previousProgress,
        messages: [...history.map(({ message }) => message), ...input.messages],
        historyRunLengths,
        checkpointSource: { historyComplete, historyRunEnds, previous: checkpoint },
      };
    });
  }

  async saveProgress(
    input: Parameters<LlmConversationRepository['saveProgress']>[0],
  ): Promise<void> {
    const value = JSON.stringify(input.progress);
    const [saved] = await this.db
      .update(runs)
      .set({
        progress: sql`jsonb_set(${runs.progress}, '{state}', ${value}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(runs.tenantId, input.tenantId),
          eq(runs.id, input.runId),
          eq(runs.leaseOwner, input.attemptId),
          eq(runs.status, 'running'),
          sql`${runs.progress}->>'kind' = ${JOURNAL_KIND}`,
        ),
      )
      .returning({ id: runs.id });
    if (!saved) throw new LlmRunResumeConflictError();
  }

  async completeTurn(
    input: Parameters<LlmConversationRepository['completeTurn']>[0],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Use the same lock order as startTurn, including when completing with a checkpoint.
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.tenantId, input.tenantId),
            eq(sessions.profileId, input.agentId),
            eq(sessions.id, input.conversationId),
            eq(sessions.channel, 'llm'),
          ),
        )
        .limit(1)
        .for('update');
      if (!session) throw new LlmConversationBusyError();
      const [run] = await tx
        .update(runs)
        .set({
          status: 'completed',
          progress: null,
          leaseOwner: null,
          leaseUntil: null,
          output: input.output,
          usage: { ...input.usage },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(runs.tenantId, input.tenantId),
            eq(runs.profileId, input.agentId),
            eq(runs.sessionId, input.conversationId),
            eq(runs.id, input.runId),
            eq(runs.leaseOwner, input.attemptId),
            eq(runs.status, 'running'),
          ),
        )
        .returning({ id: runs.id });
      if (!run) throw new LlmConversationBusyError();
      if (input.generatedMessages.length) {
        await tx.insert(messages).values(
          input.generatedMessages.map((message) => ({
            tenantId: input.tenantId,
            id: randomUUID(),
            profileId: input.agentId,
            sessionId: input.conversationId,
            runId: input.runId,
            role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: storedMessage(message),
            purpose: input.purpose ?? ('answer' as const),
          })),
        );
      }
      if (input.checkpoint) {
        const { text, throughMessageId, previousThroughMessageId } = input.checkpoint;
        const now = new Date();
        await tx
          .update(sessions)
          .set({
            summary: JSON.stringify({ kind: 'jian-context-checkpoint', version: 1, text }),
            summarizedThroughId: throughMessageId,
            summarizedUpTo: now,
          })
          .where(
            and(
              eq(sessions.tenantId, input.tenantId),
              eq(sessions.profileId, input.agentId),
              eq(sessions.id, input.conversationId),
              eq(sessions.channel, 'llm'),
              sql`${sessions.summarizedThroughId} IS NOT DISTINCT FROM ${previousThroughMessageId ?? null}::uuid`,
              sql`EXISTS (
            SELECT 1
            FROM messages cursor_message
            LEFT JOIN runs cursor_run ON cursor_run.id = cursor_message.run_id
              AND cursor_run.tenant_id = cursor_message.tenant_id
            WHERE cursor_message.id = ${throughMessageId}
              AND cursor_message.tenant_id = ${input.tenantId}
              AND cursor_message.profile_id = ${input.agentId}
              AND cursor_message.session_id = ${input.conversationId}
              AND (cursor_run.status = 'completed' OR cursor_message.purpose = 'live-call')
              AND cursor_message.seq > COALESCE((
                SELECT previous.seq FROM messages previous
                WHERE previous.id = ${previousThroughMessageId ?? null}
                  AND previous.tenant_id = ${input.tenantId}
                  AND previous.session_id = ${input.conversationId}
              ), 0)
          )`,
            ),
          );
      }
    });
  }

  async failTurn(
    tenantId: string,
    runId: string,
    attemptId: string,
    message: string,
    status: 'failed' | 'interrupted' = 'failed',
    partialUsage?: ChatUsage,
  ): Promise<void> {
    await this.db
      .update(runs)
      .set({
        status,
        leaseOwner: null,
        leaseUntil: null,
        error: message,
        updatedAt: new Date(),
        ...(partialUsage ? { usage: { ...partialUsage } } : {}),
      })
      .where(
        and(
          eq(runs.tenantId, tenantId),
          eq(runs.id, runId),
          eq(runs.leaseOwner, attemptId),
          eq(runs.status, 'running'),
        ),
      );
  }

  async list(
    tenantId: string,
    agentId: string,
    includeArchived = false,
  ): Promise<LlmConversationSummary[]> {
    const sessionRuns = and(
      eq(runs.tenantId, sessions.tenantId),
      eq(runs.profileId, sessions.profileId),
      eq(runs.sessionId, sessions.id),
    );
    const lastCompleted = this.db
      .select({ at: runs.updatedAt })
      .from(runs)
      .where(and(sessionRuns, eq(runs.status, 'completed')))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(1)
      .as('last_completed');
    const listByArchive = (archived: boolean) =>
      this.db
        .select({
          id: sessions.id,
          title: sessions.title,
          // Only unresolved regular chats need a preview, including earlier timed-out titles.
          titleInput: sql<
            string | null
          >`case when ${sessions.origin} is null and ${sessions.title} = ${NEW_THREAD_TITLE}
            then (select left(${runs.input}, 32000) from ${runs} where ${sessionRuns}
              order by ${runs.createdAt}, ${runs.id} limit 1) end`,
          contactTitle: contacts.title,
          channelType: channels.type,
          createdAt: sessions.createdAt,
          lastCompletedAt: lastCompleted.at,
          workspace: sessions.workspace,
          status: sql<LlmConversationSummary['status']>`coalesce((
          select case
            when r.status = 'running' and r.lease_until >= ${Date.now()} then
              case when exists(select 1 from jsonb_array_elements(r.autonomy->'requests') item
                where not (item ? 'answer')) then 'pending' else 'running' end
            when r.status = 'queued' then 'running'
            when r.status = 'waiting' then 'pending'
            when r.status = 'completed' then 'done'
            else 'idle'
          end from runs r
          where r.tenant_id = ${sessions}.${sql.identifier(sessions.tenantId.name)}
            and r.profile_id = ${sessions}.${sql.identifier(sessions.profileId.name)}
            and r.session_id = ${sessions}.${sql.identifier(sessions.id.name)}
          order by r.created_at desc, r.id desc limit 1
        ), 'idle')`,
        })
        .from(sessions)
        .leftJoin(
          contacts,
          and(
            eq(sessions.origin, 'channel'),
            eq(contacts.sessionId, sessions.id),
            eq(contacts.tenantId, tenantId),
            eq(contacts.profileId, agentId),
          ),
        )
        .leftJoin(
          channels,
          and(
            eq(channels.id, contacts.channelId),
            eq(channels.tenantId, tenantId),
            eq(channels.profileId, agentId),
            isNull(channels.revokedAt),
          ),
        )
        .leftJoinLateral(lastCompleted, sql`true`)
        .where(
          and(
            conversationScope(tenantId, agentId),
            or(isNull(sessions.origin), inArray(channels.type, ['whatsapp', 'telegram'])),
            archived ? isNotNull(sessions.archivedAt) : isNull(sessions.archivedAt),
          ),
        )
        .orderBy(desc(sql`greatest(${sessions.createdAt}, ${lastCompleted.at})`), desc(sessions.id))
        .limit(100)
        .then((rows) =>
          rows.map(
            ({
              workspace,
              channelType,
              contactTitle,
              titleInput,
              ...row
            }): LlmConversationSummary => ({
              ...row,
              title: titleInput ? pendingTitle(titleInput) : row.title,
              ...(channelType === 'whatsapp' || channelType === 'telegram'
                ? {
                    channel: channelType,
                    title:
                      row.title === NEW_THREAD_TITLE || !row.title
                        ? contactTitle?.trim() ||
                          (channelType === 'whatsapp' ? 'WhatsApp' : 'Telegram')
                        : row.title,
                  }
                : {}),
              sources: savedChatSources(workspace),
              archived,
              createdAt: row.createdAt.toISOString(),
              lastCompletedAt: row.lastCompletedAt?.toISOString(),
            }),
          ),
        );
    if (!includeArchived) return listByArchive(false);
    return (await Promise.all([listByArchive(false), listByArchive(true)])).flat();
  }

  async readTitleSource({
    tenantId,
    agentId,
    conversationId,
  }: ConversationScope): Promise<ConversationTitleSource | null> {
    const [row] = await this.db
      .select({ input: runs.input, model: runs.modelSelection })
      .from(sessions)
      .leftJoin(
        runs,
        and(
          eq(runs.tenantId, sessions.tenantId),
          eq(runs.profileId, sessions.profileId),
          eq(runs.sessionId, sessions.id),
        ),
      )
      .where(conversationScope(tenantId, agentId, conversationId))
      .orderBy(asc(runs.createdAt), asc(runs.id))
      .limit(1);
    if (!row) return null;

    const provider = chatProviderKinds.find((kind) => kind === row.model?.provider);
    const { modelId, accountId } = row.model ?? {};
    const model =
      provider && typeof modelId === 'string'
        ? { provider, modelId, accountId: typeof accountId === 'string' ? accountId : undefined }
        : undefined;
    if (!row.input) return { model };
    try {
      const input: unknown = JSON.parse(row.input);
      return { model, firstMessage: Array.isArray(input) ? input[0] : undefined };
    } catch {
      return { model, firstMessage: row.input };
    }
  }

  async setInitialTitle({ tenantId, agentId, conversationId }: ConversationScope, title: string) {
    await this.db
      .update(sessions)
      .set({ title })
      .where(
        and(
          conversationScope(tenantId, agentId, conversationId),
          eq(sessions.title, NEW_THREAD_TITLE),
        ),
      );
  }

  async update(
    ...[tenantId, agentId, conversationId, changes]: Parameters<LlmConversationRepository['update']>
  ) {
    return this.db.transaction(async (tx) => {
      const scope = conversationScope(tenantId, agentId, conversationId);
      if (
        changes.archived === true &&
        !(await lockInactiveConversation(tx, tenantId, conversationId, scope))
      )
        return false;
      const updated = await tx
        .update(sessions)
        .set({
          title: changes.title,
          archivedAt:
            changes.archived === undefined ? undefined : changes.archived ? new Date() : null,
        })
        .where(scope)
        .returning({ id: sessions.id });
      return updated.length > 0;
    });
  }

  async read(
    tenantId: string,
    agentId: string,
    conversationId: string,
    before?: string,
  ): Promise<LlmConversationMessage[] | null> {
    const [session] = await this.db
      .select({ id: sessions.id, origin: sessions.origin })
      .from(sessions)
      .where(
        and(
          eq(sessions.tenantId, tenantId),
          eq(sessions.profileId, agentId),
          eq(sessions.id, conversationId),
          eq(sessions.channel, 'llm'),
        ),
      )
      .limit(1);
    if (!session) return null;
    const scope = and(eq(messages.tenantId, tenantId), eq(messages.sessionId, conversationId));
    const cursor = this.db
      .select({ seq: messages.seq })
      .from(messages)
      .where(and(scope, before ? eq(messages.id, before) : undefined));
    const recent = this.db
      .select({
        id: messages.id,
        runId: messages.runId,
        role: messages.role,
        content: messages.content,
        createdAt: messages.createdAt,
        seq: messages.seq,
        purpose: messages.purpose,
      })
      .from(messages)
      .where(
        and(
          scope,
          sql`${messages.purpose} is distinct from 'live-delegation'`,
          before ? lt(messages.seq, cursor) : undefined,
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(100)
      .as('recent');
    const sized = this.db
      .select({
        id: recent.id,
        runId: recent.runId,
        role: recent.role,
        content: recent.content,
        purpose: recent.purpose,
        createdAt: recent.createdAt,
        seq: recent.seq,
        bytes:
          sql<number>`sum(octet_length(${recent.content})) over (order by ${recent.seq} desc)`.as(
            'bytes',
          ),
      })
      .from(recent)
      .as('sized');
    const rows = await this.db
      .select()
      .from(sized)
      .where(lte(sized.bytes, 25_000_000))
      .orderBy(asc(sized.seq));
    // Each channel turn has one incoming message. Its model input may contain only
    // a transcript. Resolve originals for this page without loading audio into history.
    const recordings = new Map<string, NonNullable<LlmConversationMessage['receivedAudio']>>();
    const runIds = rows.flatMap((row) => (row.runId && row.role === 'user' ? [row.runId] : []));
    if (session.origin === 'channel' && runIds.length) {
      const files = await this.db
        .select({ id: mediaAssets.id, runId: mediaAssets.runId, mediaType: mediaAssets.mimeType })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.tenantId, tenantId),
            eq(mediaAssets.profileId, agentId),
            eq(mediaAssets.sessionId, conversationId),
            eq(mediaAssets.held, false),
            inArray(mediaAssets.runId, runIds),
            sql`${mediaAssets.sourceKey} = 'received:' || ${mediaAssets.id}::text`,
            sql`${mediaAssets.mimeType} like 'audio/%'`,
          ),
        );
      for (const { runId, id, mediaType } of files) {
        if (runId) recordings.set(runId, { id, mediaType });
      }
    }
    const history: LlmConversationMessage[] = rows.map((row) => {
      const { message, liveCall, liveDelegated } = parseMessage(row.content, row.role);
      const receivedAudio =
        message.role === 'user' && row.runId ? recordings.get(row.runId) : undefined;
      return {
        ...(receivedAudio && { receivedAudio }),
        id: row.id,
        role: message.role,
        content: row.purpose === 'live-call' ? '' : message.content,
        ...(row.purpose === 'live-call' && liveCall ? { liveCall } : {}),
        ...(row.purpose === 'live-message' && liveDelegated ? { liveDelegated } : {}),
        createdAt: row.createdAt.toISOString(),
      };
    });
    if (!before && session.origin === 'channel') {
      const [live] = await this.db
        .select({ id: runs.id, progress: runs.progress, at: runs.updatedAt })
        .from(runs)
        .where(and(activeRun(tenantId, conversationId), eq(runs.profileId, agentId)))
        .limit(1);
      const state = storedProgress(live?.progress)?.state;
      if (live && state) {
        const generated = [...state.generated];
        if (state.pending?.results.length)
          generated.push({ role: 'tool', content: state.pending.results });
        for (const [i, message] of generated.entries()) {
          if (message.role === 'system') continue;
          const id = createHash('sha256').update(`${live.id}:${i}`).digest('hex');
          history.push({
            id: `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`,
            role: message.role,
            content: message.content,
            inProgress: true,
            createdAt: live.at.toISOString(),
          });
        }
      }
    }
    return history;
  }

  async usage(input: Parameters<LlmConversationRepository['usage']>[0]) {
    const since = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
    const conditions = [
      eq(runs.tenantId, input.tenantId),
      eq(runs.status, 'completed'),
      eq(sessions.tenantId, input.tenantId),
      eq(sessions.channel, 'llm'),
      gte(runs.createdAt, since),
      ...(input.agentId ? [eq(runs.profileId, input.agentId)] : []),
    ];
    const rows = await this.db
      .select({ model: runs.model, usage: runs.usage })
      .from(runs)
      .innerJoin(sessions, eq(sessions.id, runs.sessionId))
      .where(and(...conditions))
      .orderBy(desc(runs.createdAt))
      .limit(10_000);
    const totals = new Map<
      string,
      {
        provider: string;
        modelId: string;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        cachedInputTokens: number;
        estimatedCostUsd: number;
        hasUnpriced: boolean;
        unpricedCalls: number;
      }
    >();
    for (const row of rows) {
      const model = (row.model ?? {}) as { provider?: unknown; modelId?: unknown };
      const usage = (row.usage ?? {}) as Record<string, unknown>;
      const provider = typeof model.provider === 'string' ? model.provider : 'unknown';
      const modelId = typeof model.modelId === 'string' ? model.modelId : 'unknown';
      const key = `${provider}:${modelId}`;
      const current = totals.get(key) ?? {
        provider,
        modelId,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        estimatedCostUsd: 0,
        hasUnpriced: false,
        unpricedCalls: 0,
      };
      current.calls += 1;
      current.inputTokens += typeof usage.inputTokens === 'number' ? usage.inputTokens : 0;
      current.outputTokens += typeof usage.outputTokens === 'number' ? usage.outputTokens : 0;
      current.cachedInputTokens +=
        typeof usage.cachedInputTokens === 'number' ? usage.cachedInputTokens : 0;
      if (typeof usage.costUsd === 'number') current.estimatedCostUsd += usage.costUsd;
      else {
        current.hasUnpriced = true;
        current.unpricedCalls += 1;
      }
      totals.set(key, current);
    }
    return [...totals.values()].map(({ hasUnpriced, ...item }) => ({
      ...item,
      estimatedCostUsd: hasUnpriced && item.estimatedCostUsd === 0 ? null : item.estimatedCostUsd,
    }));
  }

  async delete(tenantId: string, agentId: string, conversationId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const scope = conversationScope(tenantId, agentId, conversationId);
      if (!(await lockInactiveConversation(tx, tenantId, conversationId, scope))) return false;
      await tx.delete(sessions).where(scope);
      return true;
    });
  }
}

async function lockInactiveConversation(
  tx: Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0],
  tenantId: string,
  conversationId: string,
  scope: ReturnType<typeof conversationScope>,
) {
  const [session] = await tx.select({ id: sessions.id }).from(sessions).where(scope).for('update');
  if (!session) return false;
  const [running] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(activeRun(tenantId, conversationId))
    .limit(1);
  if (running) throw new LlmConversationBusyError();
  return true;
}
