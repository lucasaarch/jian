/**
 * Checkpoint between provider calls. The full proposed batch commits before any
 * tool starts. A worker taking over a started external operation must use its
 * saved receipt or report an unknown outcome instead of issuing it again.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, isNotNull, isNull, max, sql } from 'drizzle-orm';
import { db, type JianTransaction } from '#gateway/database/default.js';
import type { BrowserCommand } from '#gateway/features/browser/protocol.js';
import type { TurnStreamEvent } from '#gateway/features/conversations/turn-protocol.js';
import {
  addUsage,
  appendFrames,
  type ConversationScope,
  type FrameInput,
  lockWritableTurn,
  type OwnedTurn,
} from '#gateway/features/conversations/turn-state.js';
import type {
  InferenceMessage,
  InferenceToolCall,
  InferenceToolResult,
} from '#gateway/features/inference/types.js';
import { conversationToolCalls as calls, conversationRuns as runs } from '#gateway/schema.js';
import { toolResultForModelContext } from './tool-result-context.js';

type Usage = Extract<TurnStreamEvent, { type: 'usage' }>['usage'];
export type SavedToolCall = typeof calls.$inferSelect;
export type ToolOutcome = { output: unknown; isError: boolean };

export function readToolSteps(draftId: string) {
  return db
    .select()
    .from(calls)
    .where(eq(calls.draftId, draftId))
    .orderBy(asc(calls.step), asc(calls.position));
}

export async function saveToolBatch(
  turn: OwnedTurn,
  draftId: string,
  textOffset: number,
  batch: InferenceToolCall[],
  usage?: Usage,
) {
  return db.transaction(async (tx) => {
    const run = await lockWritableTurn(tx, turn);
    if (!run) return false;

    const [last] = await tx
      .select({ step: max(calls.step) })
      .from(calls)
      .where(eq(calls.draftId, draftId));
    const step = (last?.step ?? 0) + 1;
    const entries = batch.map(({ toolCallId, toolName, input }, position) => ({
      id: randomUUID(),
      runId: turn.runId,
      draftId,
      step,
      position,
      textOffset,
      callId: toolCallId,
      name: toolName,
      input: input ?? {},
    }));
    await tx.insert(calls).values(entries);
    await tx.update(runs).set(addUsage(run, usage)).where(eq(runs.id, turn.runId));
    await appendFrames(
      tx,
      turn.runId,
      entries.map((call) => ({ frame: progressFrame(call, 'queued'), toolCallRowId: call.id })),
    );
    return true;
  });
}

function callFrame(call: Pick<SavedToolCall, 'callId' | 'name' | 'input'>): InferenceToolCall {
  return { type: 'tool-call', toolCallId: call.callId, toolName: call.name, input: call.input };
}

// The same call ID updates older clients' existing activity row and lets new
// clients distinguish the queued proposal from the operation actually running.
function progressFrame(
  call: Pick<SavedToolCall, 'callId' | 'name' | 'input'>,
  phase: 'queued' | 'running',
): Extract<TurnStreamEvent, { type: 'tool-call' }> {
  return { ...callFrame(call), phase };
}

function resultFrame(
  call: Pick<SavedToolCall, 'callId' | 'name' | 'output' | 'isError' | 'runId'>,
  model?: { provider: string; modelId: string },
  keepRecoveryPage = true,
): InferenceToolResult {
  return {
    type: 'tool-result',
    toolCallId: call.callId,
    toolName: call.name,
    output: model
      ? toolResultForModelContext(
          {
            callId: call.callId,
            runId: call.runId,
            name: call.name,
            output: call.output,
            isError: call.isError,
          },
          model.provider,
          model.modelId,
          keepRecoveryPage,
        )
      : call.output,
    ...(call.isError ? { isError: true } : {}),
  };
}

export async function beginTool(
  turn: OwnedTurn,
  call: SavedToolCall,
  reportProgress: boolean,
  command?: BrowserCommand,
) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn))) return false;

    const [started] = await tx
      .update(calls)
      .set({
        status: 'running',
        ...(command && { browserDeadline: sql`clock_timestamp() + interval '45 seconds'` }),
      })
      .where(and(eq(calls.id, call.id), eq(calls.runId, turn.runId), eq(calls.status, 'pending')))
      .returning({ id: calls.id });
    if (!started) return false;

    const frames: FrameInput[] = reportProgress
      ? [{ frame: progressFrame(call, 'running'), toolCallRowId: call.id }]
      : [];
    if (command)
      frames.push({
        type: 'browser-request',
        requestId: call.id,
        conversationId: turn.conversationId,
        command,
      });
    if (frames.length) await appendFrames(tx, turn.runId, frames);
    return true;
  });
}

async function recordOutcome(
  tx: JianTransaction,
  runId: string,
  callId: string,
  outcome: ToolOutcome,
) {
  const [saved] = await tx
    .update(calls)
    .set({ ...outcome, output: outcome.output ?? null, status: 'done' })
    .where(and(eq(calls.id, callId), eq(calls.runId, runId), eq(calls.status, 'running')))
    .returning();
  if (saved)
    await appendFrames(tx, runId, [{ frame: resultFrame(saved), toolCallRowId: saved.id }]);
  return Boolean(saved);
}

export function finishTool(turn: OwnedTurn, id: string, outcome: ToolOutcome) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn))) return false;
    return recordOutcome(tx, turn.runId, id, outcome);
  });
}

async function lockBrowserRun(tx: JianTransaction, scope: ConversationScope, id: string) {
  const [run] = await tx
    .select({ id: runs.id, status: runs.status, cancelled: runs.cancelRequestedAt })
    .from(runs)
    .where(
      and(
        eq(runs.id, tx.select({ id: calls.runId }).from(calls).where(eq(calls.id, id))),
        eq(runs.tenantId, scope.tenantId),
        eq(runs.agentId, scope.agentId),
        eq(runs.conversationId, scope.conversationId),
      ),
    )
    .for('update');
  return run;
}

/** Authorize one Desktop to execute a replayable browser request across tabs, clients, and replicas. */
export function claimBrowserRequest(scope: ConversationScope, id: string) {
  return db.transaction(async (tx) => {
    const run = await lockBrowserRun(tx, scope, id);
    if (run?.status !== 'running' || run.cancelled) return false;

    const [claimed] = await tx
      .update(calls)
      .set({ browserClaimedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(calls.id, id),
          eq(calls.status, 'running'),
          isNull(calls.browserClaimedAt),
          gt(calls.browserDeadline, sql`clock_timestamp()`),
        ),
      )
      .returning({ id: calls.id });
    return Boolean(claimed);
  });
}

/**
 * Save a browser result even while the worker is changing replicas. The run
 * lock serializes the receipt with the deadline, cancellation, and SSE writes.
 * Older Desktops answer their initiating stream directly. Current Desktops
 * must claim a replayed event before executing it, so replay is safe for them.
 */
export function receiveBrowserResult(scope: ConversationScope, id: string, outcome: ToolOutcome) {
  return db.transaction(async (tx) => {
    const run = await lockBrowserRun(tx, scope, id);
    if (!run) return false;

    const [pending] = await tx
      .select({ status: calls.status, expiresAt: calls.browserDeadline })
      .from(calls)
      .where(and(eq(calls.id, id), isNotNull(calls.browserDeadline)));
    if (!pending) return false;
    if (pending.status === 'done') return true;
    if (run.status !== 'running' || run.cancelled || !pending.expiresAt) return false;

    const [live] = await tx
      .select({ id: calls.id })
      .from(calls)
      .where(and(eq(calls.id, id), gt(calls.browserDeadline, sql`clock_timestamp()`)));
    return live ? recordOutcome(tx, run.id, id, outcome) : false;
  });
}

export async function readToolStep(id: string) {
  const [call] = await db.select().from(calls).where(eq(calls.id, id));
  return call;
}

/** Preserve provider order across batches without adding duplicate messages to stored history. */
export function replayToolSteps(
  draft: string,
  steps: SavedToolCall[],
  model: { provider: string; modelId: string },
) {
  const messages: InferenceMessage[] = [];
  let offset = 0;

  const latestStep = steps.at(-1)?.step;
  for (const step of groupByStep(steps)) {
    const at = step[0]?.textOffset ?? offset;
    const text = draft.slice(offset, at);
    messages.push({
      role: 'assistant',
      content: [...(text ? [{ type: 'text' as const, text }] : []), ...step.map(callFrame)],
    });
    messages.push({
      role: 'tool',
      content: step.map((call) => resultFrame(call, model, call.step === latestStep)),
    });
    offset = at;
  }
  return { messages, offset, suffix: draft.slice(offset) };
}

function groupByStep(steps: SavedToolCall[]) {
  const groups = new Map<number, SavedToolCall[]>();
  for (const call of steps) {
    const group = groups.get(call.step);
    if (group) group.push(call);
    else groups.set(call.step, [call]);
  }
  return groups.values();
}

export function toolHistoryParts(draft: string, calls: SavedToolCall[]) {
  const parts: (
    | ReturnType<typeof progressFrame>
    | InferenceToolResult
    | { type: 'text'; text: string }
  )[] = [];
  let offset = 0;
  for (const batch of groupByStep(calls)) {
    const at = batch[0]?.textOffset ?? offset;
    if (at > offset) parts.push({ type: 'text', text: draft.slice(offset, at) });
    parts.push(
      ...batch.map((call) =>
        call.status === 'done'
          ? callFrame(call)
          : progressFrame(call, call.status === 'running' ? 'running' : 'queued'),
      ),
      ...batch.filter(({ status }) => status === 'done').map((call) => resultFrame(call)),
    );
    offset = at;
  }
  if (offset < draft.length) parts.push({ type: 'text', text: draft.slice(offset) });
  return parts;
}
