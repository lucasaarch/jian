import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type {
  LlmConversationMessage,
  LlmConversationRepository,
} from '../../core/llm/conversation-ports.js';
import { LlmConversationBusyError } from '../../core/llm/conversation-ports.js';
import type { ChatMessage } from '../../core/llm/ports.js';
import type { JianDatabase } from './postgres-database.js';
import { agents, messages, runs, sessions } from './schema.js';

function storedMessage(message: ChatMessage): string {
  return JSON.stringify({ version: 1, message });
}

function parseMessage(value: string, role: 'user' | 'assistant'): ChatMessage {
  try {
    const parsed = JSON.parse(value) as { version?: number; message?: ChatMessage };
    if (parsed.version === 1 && parsed.message) return parsed.message;
  } catch {
    // Older chat rows store plain text.
  }
  return { role, content: value };
}

export class PostgresLlmConversationRepository implements LlmConversationRepository {
  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: JianDatabase;

  async startTurn(input: Parameters<LlmConversationRepository['startTurn']>[0]) {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ version: agents.version })
        .from(agents)
        .where(and(eq(agents.tenantId, input.tenantId), eq(agents.id, input.agentId)))
        .limit(1);
      if (!agent) return null;

      let sessionId = input.conversationId;
      if (sessionId) {
        const [session] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.tenantId, input.tenantId),
              eq(sessions.profileId, input.agentId),
              eq(sessions.id, sessionId),
              eq(sessions.channel, 'llm'),
            ),
          )
          .limit(1)
          .for('update');
        if (!session) return null;
        const [running] = await tx
          .select({ id: runs.id })
          .from(runs)
          .where(
            and(
              eq(runs.tenantId, input.tenantId),
              eq(runs.sessionId, sessionId),
              eq(runs.status, 'running'),
              gte(runs.leaseUntil, Date.now()),
            ),
          )
          .limit(1);
        if (running) throw new LlmConversationBusyError();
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
      } else {
        sessionId = randomUUID();
        const first = input.messages.find((message) => message.role === 'user');
        const textTitle = first
          ? (typeof first.content === 'string'
              ? first.content
              : first.content
                  .filter((part) => part.type === 'text')
                  .map((part) => part.text)
                  .join(' ')
            ).slice(0, 120)
          : '';
        const attachment = Array.isArray(first?.content)
          ? first.content.find((part) => part.type === 'file' || part.type === 'image')
          : undefined;
        const title = textTitle.trim() || attachment?.filename?.slice(0, 120) || 'New conversation';
        await tx.insert(sessions).values({
          tenantId: input.tenantId,
          id: sessionId,
          profileId: input.agentId,
          title,
          channel: 'llm',
        });
      }

      // Compute the cumulative budget in PostgreSQL before transferring large attachment rows.
      const historyBudget = input.historyBudget;
      const historyRows =
        input.conversationId && historyBudget.bytes && historyBudget.messages
          ? await tx.execute<{ role: 'user' | 'assistant'; content: string }>(sql`
          WITH recent AS (
            SELECT m.role, m.content, m.seq, m.run_id
            FROM messages m JOIN runs r ON r.id = m.run_id AND r.tenant_id = m.tenant_id
            WHERE m.tenant_id = ${input.tenantId} AND m.session_id = ${sessionId}
              AND r.status = 'completed'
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
          SELECT role, content FROM sized
          WHERE bytes <= ${historyBudget.bytes} AND position <= ${historyBudget.messages}
            AND NOT EXISTS (SELECT 1 FROM boundary WHERE boundary.run_id = sized.run_id)
          ORDER BY seq
        `)
          : undefined;

      const runId = randomUUID();
      const requestKey = randomUUID();
      const userInput = input.messages
        .filter((message) => message.role === 'user')
        .map((message) => message.content);
      await tx.insert(runs).values({
        tenantId: input.tenantId,
        id: runId,
        profileId: input.agentId,
        sessionId,
        profileVersion: agent.version,
        requestKey,
        input: JSON.stringify(userInput),
        status: 'running',
        leaseUntil: Date.now() + 180_000,
        model: {
          provider: input.provider,
          ...(input.accountId ? { accountId: input.accountId } : {}),
          modelId: input.modelId,
        },
        modelSelection: {
          provider: input.provider,
          ...(input.accountId ? { accountId: input.accountId } : {}),
          modelId: input.modelId,
        },
      });
      await tx.insert(messages).values(
        input.messages.map((message) => ({
          tenantId: input.tenantId,
          id: randomUUID(),
          profileId: input.agentId,
          sessionId,
          runId,
          role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
          content: storedMessage(message),
          purpose: 'answer' as const,
        })),
      );
      const history = historyRows?.rows.map((row) => parseMessage(row.content, row.role)) ?? [];
      // A client tool result can be saved in the turn after its call.
      while (history[0]?.role === 'tool') history.shift();
      return { conversationId: sessionId, runId, messages: [...history, ...input.messages] };
    });
  }

  async completeTurn(
    input: Parameters<LlmConversationRepository['completeTurn']>[0],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(messages).values(
        input.generatedMessages.map((message) => ({
          tenantId: input.tenantId,
          id: randomUUID(),
          profileId: input.agentId,
          sessionId: input.conversationId,
          runId: input.runId,
          role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
          content: storedMessage(message),
          purpose: 'answer' as const,
        })),
      );
      await tx
        .update(runs)
        .set({
          status: 'completed',
          leaseUntil: null,
          output: input.output,
          usage: { ...input.usage },
          updatedAt: new Date(),
        })
        .where(and(eq(runs.tenantId, input.tenantId), eq(runs.id, input.runId)));
    });
  }

  async failTurn(
    tenantId: string,
    runId: string,
    message: string,
    status: 'failed' | 'interrupted' = 'failed',
  ): Promise<void> {
    await this.db
      .update(runs)
      .set({ status, leaseUntil: null, error: message, updatedAt: new Date() })
      .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)));
  }

  async list(tenantId: string, agentId: string) {
    const rows = await this.db
      .select({ id: sessions.id, title: sessions.title, createdAt: sessions.createdAt })
      .from(sessions)
      .where(
        and(
          eq(sessions.tenantId, tenantId),
          eq(sessions.profileId, agentId),
          eq(sessions.channel, 'llm'),
        ),
      )
      .orderBy(desc(sessions.createdAt))
      .limit(100);
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async read(
    tenantId: string,
    agentId: string,
    conversationId: string,
    before?: string,
  ): Promise<LlmConversationMessage[] | null> {
    const [session] = await this.db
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
        role: messages.role,
        content: messages.content,
        createdAt: messages.createdAt,
        seq: messages.seq,
      })
      .from(messages)
      .where(and(scope, before ? lt(messages.seq, cursor) : undefined))
      .orderBy(desc(messages.seq))
      .limit(100)
      .as('recent');
    const sized = this.db
      .select({
        id: recent.id,
        role: recent.role,
        content: recent.content,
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
    return rows.map((row) => {
      const message = parseMessage(row.content, row.role);
      return {
        id: row.id,
        role: message.role,
        content: message.content,
        createdAt: row.createdAt.toISOString(),
      };
    });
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
    const deleted = await this.db
      .delete(sessions)
      .where(
        and(
          eq(sessions.tenantId, tenantId),
          eq(sessions.profileId, agentId),
          eq(sessions.id, conversationId),
          eq(sessions.channel, 'llm'),
        ),
      )
      .returning({ id: sessions.id });
    return deleted.length > 0;
  }
}
