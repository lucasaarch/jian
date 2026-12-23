import type { ContextPolicy, ModelConfig, SessionContext } from '@jian/contracts';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { VISUAL_PAGE_TOKENS } from '../context/budget.js';
import { compactionThreshold } from '../context/compaction.js';
import { measuredScale } from '../context/scale.js';
import type { Queryable } from '../storage/database.js';
import { checkpoints, runs } from '../storage/schema.js';

const count = (value: unknown) => Math.max(0, Math.round(Number(value ?? 0)) || 0);

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function compositionOf(value: unknown, used: number | null) {
  const prompt = record(value);
  // Step checkpoints store the three breakdown fields beside `parts`; compaction checkpoints
  // wrap them under `breakdown` to keep the top-level compaction record small and readable.
  const breakdown = record(prompt?.breakdown) ?? prompt;
  if (!breakdown) return null;
  const parts = record(prompt?.parts) ?? {};

  const messages = count(breakdown.messages);
  const visualPages = count(parts.visualPages);
  const visualTokens = Math.min(messages, visualPages * VISUAL_PAGE_TOKENS);
  const messageBudget = messages - visualTokens;
  const classified = [
    count(parts.skills),
    count(parts.automaticMemory) + count(parts.memoryTools),
    count(parts.historyTools) + count(parts.activeTools),
    count(parts.conversation),
    count(parts.documents),
  ];
  const classifiedTotal = classified.reduce((sum, value) => sum + value, 0);
  const messageScale =
    classifiedTotal > messageBudget && classifiedTotal ? messageBudget / classifiedTotal : 1;
  const detailed = Boolean(record(prompt?.parts));
  const base = detailed
    ? [
        count(breakdown.system),
        count(breakdown.tools),
        ...classified.map((value) => value * messageScale),
        visualTokens,
        Math.max(0, messageBudget - classifiedTotal * messageScale),
      ]
    : [count(breakdown.system), count(breakdown.tools), messages];
  const estimate = count(prompt?.estimatedTokens) || base.reduce((sum, value) => sum + value, 0);
  const factor = estimate > 0 ? (used ?? estimate * Number(prompt?.scale || 1)) / estimate : 1;
  const labels = detailed
    ? ([
        ['instructions', 'System instructions'],
        ['tool-definitions', 'Tool definitions'],
        ['skills', 'Skills'],
        ['memory', 'Memory'],
        ['tool-activity', 'Tool activity'],
        ['conversation', 'Conversation'],
        ['documents', 'Documents and media'],
        ['visual-pages', 'Visual pages'],
        ['other', 'Other context'],
      ] as const)
    : ([
        ['instructions', 'System instructions'],
        ['tool-definitions', 'Tool definitions'],
        ['messages', 'Messages and media'],
      ] as const);

  return {
    detailed,
    sections: labels.map(([key, label], index) => ({
      key,
      label,
      tokens: Math.max(0, Math.round((base[index] ?? 0) * factor)),
    })),
    visualPages,
  };
}

/**
 * How full a conversation's context is, read from what the runtime already records: each step's
 * checkpoint holds the input its call took, and each compaction what it came to. The room is the
 * last run's own policy, derived from its model; before any run, the agent's.
 */
export async function sessionContext(
  db: Queryable,
  profileId: string,
  sessionId: string,
  agent: { policy: ContextPolicy; model: Pick<ModelConfig, 'provider' | 'modelId'> },
): Promise<SessionContext> {
  const here = and(eq(runs.profileId, profileId), eq(runs.sessionId, sessionId));
  const [totals] = await db
    .select({
      input: sql<string>`coalesce(sum((${runs.usage}->>'inputTokens')::numeric), 0)`,
      cached: sql<string>`coalesce(sum((${runs.usage}->>'cachedInputTokens')::numeric), 0)`,
      written: sql<string>`coalesce(sum((${runs.usage}->>'cacheWriteTokens')::numeric), 0)`,
      output: sql<string>`coalesce(sum((${runs.usage}->>'outputTokens')::numeric), 0)`,
      turns: sql<string>`count(*)`,
    })
    .from(runs)
    .where(and(here, isNotNull(runs.usage)));

  const latest = (phase: string) =>
    db
      .select({
        at: checkpoints.createdAt,
        data: checkpoints.data,
        policy: runs.contextPolicy,
        model: runs.model,
      })
      .from(checkpoints)
      .innerJoin(runs, eq(runs.id, checkpoints.runId))
      .where(
        and(
          here,
          eq(checkpoints.profileId, profileId),
          sql`${checkpoints.data}->>'phase' = ${phase}`,
        ),
      )
      .orderBy(desc(checkpoints.createdAt))
      .limit(1);
  const [[step], [compaction]] = await Promise.all([
    latest('step-completed'),
    latest('context-compacted'),
  ]);

  const policy = step?.policy ?? agent.policy;
  const model = step?.model ?? agent.model;
  const limit = Math.max(1, policy.inputTokens - policy.outputTokens);
  const usage = (step?.data as { usage?: { inputTokens?: unknown } } | undefined)?.usage;
  const latestStepData = step?.data as
    | { usage?: { inputTokens?: unknown }; prompt?: unknown }
    | undefined;
  const prompt = (step?.data as { prompt?: { estimatedTokens?: unknown } } | undefined)?.prompt;
  const compactedData = compaction?.data as
    | { beforeTokens?: unknown; afterTokens?: unknown; prompt?: unknown }
    | undefined;
  // A compaction after the last call is the size the next call starts from.
  const compactedLast = compaction && (!step || compaction.at > step.at);

  return {
    used: compactedLast
      ? count(compactedData?.afterTokens)
      : step
        ? count(usage?.inputTokens ?? prompt?.estimatedTokens)
        : null,
    limit,
    window: policy.inputTokens,
    // The agent's choice now, on the last run's model: what the next turn will compact at.
    compactAt: compactionThreshold(limit),
    measuredAt: (compactedLast ? compaction.at : step?.at)?.toISOString() ?? null,
    model: { provider: model.provider, modelId: model.modelId },
    composition: compactedLast
      ? compositionOf(compactedData?.prompt, count(compactedData?.afterTokens))
      : compositionOf(
          latestStepData?.prompt,
          latestStepData?.usage?.inputTokens == null
            ? null
            : count(latestStepData.usage.inputTokens),
        ),
    totals: {
      inputTokens: count(totals?.input),
      cachedInputTokens: count(totals?.cached),
      cacheWriteTokens: count(totals?.written),
      outputTokens: count(totals?.output),
      turns: count(totals?.turns),
    },
    compacted: compaction
      ? {
          at: compaction.at.toISOString(),
          beforeTokens: count(compactedData?.beforeTokens),
          afterTokens: count(compactedData?.afterTokens),
        }
      : null,
  };
}

/**
 * The scale the conversation's newest measured step found (see `context/scale.ts`), so a turn's
 * first step is sized as its predecessor's last one was rather than starting over from a guess.
 * Only a step of the same model counts: another tokenizer reads the same bytes differently.
 */
export async function lastPromptScale(
  db: Queryable,
  profileId: string,
  sessionId: string,
  model: Pick<ModelConfig, 'provider' | 'modelId'>,
): Promise<number | undefined> {
  const [step] = await db
    .select({ data: checkpoints.data })
    .from(checkpoints)
    .innerJoin(runs, eq(runs.id, checkpoints.runId))
    .where(
      and(
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        eq(checkpoints.profileId, profileId),
        sql`${checkpoints.data}->>'phase' = 'step-completed'`,
        // A step the provider reported nothing for was charged its own estimate: a ratio of one.
        sql`coalesce(${checkpoints.data}->'usage'->>'estimated', 'false') <> 'true'`,
        // The step's own model, which a run without a chosen one does not store.
        sql`${checkpoints.data}->'prompt'->'model'->>'provider' = ${model.provider}`,
        sql`${checkpoints.data}->'prompt'->'model'->>'modelId' = ${model.modelId}`,
      ),
    )
    .orderBy(desc(checkpoints.createdAt))
    .limit(1);
  const data = step?.data as
    | { usage?: { inputTokens?: unknown }; prompt?: { estimatedTokens?: unknown } }
    | undefined;
  return measuredScale(Number(data?.usage?.inputTokens), Number(data?.prompt?.estimatedTokens));
}

/**
 * When the conversation last sent a step on this model, which is when the provider's cache of
 * its prompt starts; undefined when it never did. A step records when it was sent; one from
 * before that did is read at its end, which is later. Another model's steps wrote another
 * cache, so they do not count.
 */
export async function lastStepAt(
  db: Queryable,
  profileId: string,
  sessionId: string,
  model: Pick<ModelConfig, 'provider' | 'modelId'>,
): Promise<Date | undefined> {
  const [step] = await db
    // One field, not the whole step: a checkpoint's data carries the step's tool results.
    .select({
      at: checkpoints.createdAt,
      sentAt: sql<string | null>`${checkpoints.data}->'prompt'->>'sentAt'`,
    })
    .from(checkpoints)
    .innerJoin(runs, eq(runs.id, checkpoints.runId))
    .where(
      and(
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        eq(checkpoints.profileId, profileId),
        sql`${checkpoints.data}->>'phase' = 'step-completed'`,
        sql`${checkpoints.data}->'prompt'->'model'->>'provider' = ${model.provider}`,
        sql`${checkpoints.data}->'prompt'->'model'->>'modelId' = ${model.modelId}`,
      ),
    )
    .orderBy(desc(checkpoints.createdAt))
    .limit(1);
  const sentAt = step?.sentAt;
  const sent = typeof sentAt === 'string' ? new Date(sentAt) : undefined;
  return sent && !Number.isNaN(sent.getTime()) ? sent : step?.at;
}
