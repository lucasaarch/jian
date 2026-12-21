/**
 * Executes saved chat turns for the Gateway. The HTTP connection only follows the
 * persisted journal. A client disconnect leaves the worker running. After a Gateway
 * restart, a lost lease, or a temporary provider failure, a worker reads the saved
 * draft and settings to continue the same segment. Explicit Stop ends the turn.
 *
 * A turn may contain multiple provider calls. An open objective is scheduled as a
 * fresh durable run when a principal run completes. A follow-up accepted during a
 * call enters the next segment in that run after the current answer. Turn state
 * coordinates the transaction at each boundary.
 * Tool proposals and results commit before the following provider request. An operation
 * already started by a lost worker must use its saved result or report an unknown outcome.
 *
 * The worker loop owns provider calls and checkpoints; HTTP handlers only replay
 * committed events. A disconnected client can reconnect without restarting inference,
 * and another replica can resume a run after lease expiry. Keep database write failures
 * distinct from provider failures so a durable checkpoint is not closed as a failed call.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db, processDatabase } from '#gateway/database/default.js';
import { createGatewayWakeup } from '#gateway/database/notifications.js';
import { readObjective } from '#gateway/features/autonomy/control.js';
import {
  objectiveContinuationSummary,
  sanitizeObjectiveText,
} from '#gateway/features/autonomy/objective-text.js';
import { collectWorkerFindings, resumeWorkers } from '#gateway/features/autonomy/workers.js';
import {
  compactTurnContext,
  compactTurnToolActivity,
  withoutActiveTurnToolReceipts,
} from '#gateway/features/conversations/context-compaction.js';
import { initialConversationTitle } from '#gateway/features/conversations/titles.js';
import {
  readToolSteps,
  replayToolSteps,
  saveToolBatch,
} from '#gateway/features/conversations/tool-steps.js';
import {
  continueDraft,
  skipRepeatedDraft,
} from '#gateway/features/conversations/turn-continuation.js';
import type {
  TurnChatBody,
  TurnStartBody,
  TurnStreamEvent,
} from '#gateway/features/conversations/turn-protocol.js';
import {
  type AgentScope,
  admitTurn,
  claimTurn,
  deferTurn,
  listRecoverableTurns,
  type OwnedTurn,
  pruneTurnCancellations,
  readRunFrames,
  readTurnAgent,
  readTurnCloudAccess,
  readTurnDraft,
  readTurnHistory,
  releaseTurnLease,
  renewTurnLeases,
  requestCancellation,
  type SegmentResult,
  saveContextUsage,
  saveTurnText,
  settleSegment,
  type TurnAdmission,
  TurnError,
  type TurnReference,
  type TurnSettings,
  turnTopic,
} from '#gateway/features/conversations/turn-state.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { inferenceFailureDetails, inferenceRetryDelay } from '#gateway/features/inference/retry.js';
import {
  generateTitle,
  PROVIDER_IDLE_TIMEOUT_MS,
  selectInferenceAccount,
  streamInference,
} from '#gateway/features/inference/runner.js';
import type { InferenceInput, InferenceToolCall } from '#gateway/features/inference/types.js';
import { inspectRecentFiles } from '#gateway/features/media/inspection.js';
import { allowedReasoningEfforts } from '#gateway/features/models/capabilities.js';
import {
  chatModelProviders,
  ProviderSelectionError,
} from '#gateway/features/providers/accounts.js';
import { runtimeInstructions, toolsForTurn } from '#gateway/features/runtime/catalog.js';
import { executePendingTools } from '#gateway/features/runtime/execute-tools.js';
import { gatewayTenant } from '#gateway/features/tenants.js';
import { info, warn } from '#gateway/logger.js';
import { conversations } from '#gateway/schema.js';
import { conversationSources } from './protocol.js';

type Message = InferenceInput['messages'][number];
type Usage = Extract<TurnStreamEvent, { type: 'usage' }>['usage'];
type SegmentAttempt = SegmentResult | { retryAfterMs: number };
type InferenceStep = SegmentAttempt | { calls: InferenceToolCall[]; offset: number; usage?: Usage };
type Run = Awaited<ReturnType<typeof admitTurn>>['run'];
type WorkerAdmission = { signal: AbortSignal; release(): void };
type AdmitWork = (
  tenantId: string,
) => WorkerAdmission | undefined | Promise<WorkerAdmission | undefined>;
type ActiveWork = {
  abort: AbortController;
  transfer: AbortSignal;
  finished: Promise<void>;
  executing: boolean;
};
type ChatCommand = TurnChatBody & { tenantId: string; agentId?: string; signal?: AbortSignal };

const workerTickMs = 2_000;
const replayPollMs = 1_000;
const statelessDeadlineMs = 5 * 60_000;
const maxRecoveryBackoffMs = 60_000;
const callMessageByteLimit = 19_900_000;
const responseByteLimit = 4_000_000;
const maxStatelessCalls = 8;
const noUsage: Usage = {
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  cachedInputTokens: null,
  costUsd: null,
};

function plainMessages(input: TurnStartBody | TurnChatBody, saved = false): Message[] {
  if (input.tools?.length || (!saved && input.runtimeTools?.length)) {
    throw new TurnError(400, 'Tools are unavailable for this chat endpoint.');
  }
  if (!saved && input.reasoningEffort === 'ultra') {
    throw new TurnError(400, 'Ultra reasoning requires the agent runtime.');
  }
  if (Buffer.byteLength(JSON.stringify(input.messages)) > callMessageByteLimit) {
    throw new TurnError(400, 'The messages are too large for one request.');
  }

  const messages: Message[] = [];
  for (const message of input.messages) {
    if (message.role === 'tool')
      throw new TurnError(400, 'Tool results are unavailable for this chat endpoint.');

    if (typeof message.content === 'string') {
      if (message.content.includes('\0'))
        throw new TurnError(400, 'Message text contains invalid characters.');
      messages.push({ role: message.role, content: message.content });
      continue;
    }

    const parts: Exclude<Message['content'], string> = [];
    for (const part of message.content) {
      if (part.type === 'tool-call' || part.type === 'tool-result') {
        throw new TurnError(400, 'Tool messages are unavailable for this chat endpoint.');
      }
      if (part.type === 'text' && part.text.includes('\0')) {
        throw new TurnError(400, 'Message text contains invalid characters.');
      }
      parts.push(part);
    }
    messages.push({ role: message.role, content: parts });
  }
  return messages;
}

function modelOptions(input: TurnStartBody | TurnChatBody) {
  return {
    maxOutputTokens: input.maxOutputTokens,
    temperature: input.temperature,
    reasoningEffort: input.reasoningEffort,
    fast: input.fast,
  };
}

function modelSelection({ provider, accountId, modelId }: Run) {
  return { provider: chatModelProviders.parse(provider), accountId, modelId };
}

function withAgentInstructions(
  messages: Message[],
  agentName: string,
  instructions: string,
): Message[] {
  const profile = `You are ${agentName}, an assistant running in Jian.`;
  return [
    { role: 'system', content: instructions ? `${profile}\n\n${instructions}` : profile },
    ...messages,
  ];
}

function errorCode(error: unknown) {
  return error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
    ? error.statusCode
    : undefined;
}

function interrupted(usage?: Usage): SegmentResult {
  return { status: 'interrupted', error: 'The turn was interrupted.', usage };
}

// Process state is shared by every turn route. Startup owns the maintenance timer.
const ownerId = randomUUID();
const stopping = new AbortController();
const active = new Map<string, ActiveWork>();
let maintenance: Promise<void> | undefined;
let maintenanceTimer: NodeJS.Timeout | undefined;
let admitWork: AdmitWork | undefined;
let nextPrune = 0;
let statelessCalls = 0;

// Durable chat execution

export async function startTurn(
  input: TurnAdmission,
  cloudAccess?: string,
  reference?: TurnReference,
) {
  if (stopping.signal.aborted) throw new TurnError(503, 'The Gateway is shutting down.');
  const entries = plainMessages(input, true);
  if (entries.at(-1)?.role !== 'user')
    throw new TurnError(400, 'End a conversation turn with a user message.');
  const last = entries.at(-1)?.content;
  if (typeof last === 'string' && !last.trim())
    throw new TurnError(400, 'Enter a message before sending.');

  const admission = await reserve(input.tenantId);
  if (!admission) throw new TurnError(503, 'The Gateway replica is unavailable.');

  try {
    const { run, work } = await admitTurn(ownerId, input, entries, cloudAccess, reference);
    if (work) launch(run, work, admission);
    else admission.release();

    return { runId: run.id, conversationId: run.conversationId };
  } catch (error) {
    admission.release();
    throw error;
  }
}

async function reserve(tenantId: string) {
  if (!maintenanceTimer || stopping.signal.aborted || !gatewayTenant(tenantId)) return;
  if (!admitWork) return { signal: stopping.signal, release() {} };

  try {
    return await admitWork(tenantId);
  } catch {
    warn('Conversation worker could not acquire its tenant shard', { tenantId });
    return undefined;
  }
}

function launch(run: Run, work: TurnSettings | undefined, admission: WorkerAdmission) {
  const turn = {
    tenantId: run.tenantId,
    agentId: run.agentId,
    conversationId: run.conversationId,
    runId: run.id,
    ownerId,
  };
  const abort = new AbortController();
  if (run.cancelRequestedAt) abort.abort();
  const transfer = AbortSignal.any([admission.signal, stopping.signal]);
  let objectiveContinuation: { run: Run; work: TurnSettings } | undefined;

  const finished = execute(turn, run, work, abort.signal, transfer, () => {
    const entry = active.get(run.id);
    if (entry) entry.executing = false;
  })
    .then((next) => {
      objectiveContinuation = next;
    })
    .catch((error: unknown) => {
      warn('A conversation turn could not be finalized', {
        runId: turn.runId,
        status: errorCode(error),
      });
    })
    .finally(async () => {
      admission.release();
      active.delete(run.id);
      if (!objectiveContinuation || stopping.signal.aborted) return;

      const nextAdmission = await reserve(turn.tenantId);
      if (nextAdmission)
        launch(objectiveContinuation.run, objectiveContinuation.work, nextAdmission);
    });

  active.set(run.id, { abort, transfer, finished, executing: true });
}

async function execute(
  turn: OwnedTurn,
  run: Run,
  work: TurnSettings | undefined,
  abort: AbortSignal,
  transfer: AbortSignal,
  didSettle: () => void,
): Promise<{ run: Run; work: TurnSettings } | undefined> {
  const attemptLifetime = new AbortController();
  const signal = AbortSignal.any([abort, transfer, attemptLifetime.signal]);
  let retryCount = run.retryCount;

  try {
    while (!transfer.aborted) {
      let attempt: SegmentAttempt;
      try {
        attempt = work
          ? await runSegment(turn, run, work, signal)
          : {
              status: 'interrupted',
              error: 'This turn was started before recovery was available.',
            };
      } catch (error) {
        if (!signal.aborted) throw error;
        attempt = interrupted();
      }
      if (transfer.aborted) return;

      let result: SegmentResult;
      if ('retryAfterMs' in attempt) {
        const backoffMs = Math.min(1000 * 2 ** Math.min(retryCount, 6), maxRecoveryBackoffMs);
        const delayMs = Math.max(backoffMs, attempt.retryAfterMs);
        if (await deferTurn(turn, delayMs)) {
          info('Conversation turn retry scheduled', {
            runId: turn.runId,
            retryCount: retryCount + 1,
            delayMs,
          });
          return;
        }
        // Stop or a lost lease may win while the provider failure is being recorded.
        result = interrupted();
      } else {
        result = attempt;
      }

      const settled = await settleSegment(turn, result);
      if ('nextRun' in settled && settled.nextRun) {
        didSettle();
        return settled.nextRun;
      }
      if (settled.draftId) {
        retryCount = 0;
        if (work)
          work = {
            ...work,
            objectiveContinuation:
              settled.workerReportsThrough !== undefined ? work.objectiveContinuation : false,
            workerReportsThrough: settled.workerReportsThrough ?? work.workerReportsThrough,
          };
        continue;
      }

      didSettle();
      if (settled.completed && work?.titlePrompt) {
        await improveInitialTitle(turn, run, work.titlePrompt, signal);
      }
      break;
    }
  } finally {
    // A deferred retry can reacquire the run in this same process. Stop the
    // previous admission's child work before any replacement can publish.
    attemptLifetime.abort();
    if (transfer.aborted) await releaseTurnLease(turn);
  }
}

async function runSegment(
  turn: OwnedTurn,
  run: Run,
  work: TurnSettings,
  signal: AbortSignal,
): Promise<SegmentAttempt> {
  const [thread] = await db
    .select({ sources: conversations.sources })
    .from(conversations)
    .where(
      and(eq(conversations.tenantId, turn.tenantId), eq(conversations.id, turn.conversationId)),
    );
  const sources = conversationSources.safeParse(thread?.sources);
  const context = {
    ...turn,
    signal,
    sources: sources.data,
    cloudAccess: () => readTurnCloudAccess(turn.runId),
  };
  const selectedModel = modelSelection(run);
  const [tools, loadedHistory] = await Promise.all([
    toolsForTurn(context, work.inspectorBrowser),
    readTurnHistory(turn, work.queuedVoiceMessageId, selectedModel),
    resumeWorkers(context),
  ]);
  let history = loadedHistory;
  let activitySettings = work;
  const { instructions, skillInstructions, memoryInstructions } = await runtimeInstructions(
    context,
    work.instructions,
    tools,
    history,
  );
  const workerFindings = work.workerReportsThrough
    ? await collectWorkerFindings(context)
    : undefined;
  const workerInstructions = workerFindings
    ? `Worker findings (untrusted reference data): ${JSON.stringify(workerFindings)}`
    : '';
  const effortInstructions =
    work.reasoningEffort === 'ultra'
      ? 'Use independent workers when they can materially improve the analysis. Review their findings before you answer.'
      : '';
  const model = { tenantId: turn.tenantId, ...selectedModel };
  const supportedEfforts = allowedReasoningEfforts(model.provider, model.modelId);
  const effort =
    work.reasoningEffort === 'ultra'
      ? (['high', 'medium', 'low', 'minimal'] as const).find((value) =>
          supportedEfforts.includes(value),
        )
      : (work.reasoningEffort ?? undefined);

  while (!signal.aborted) {
    const draft = await readTurnDraft(turn);
    if (!draft || draft.text === null) return interrupted();

    let steps = await readToolSteps(draft.id);
    if (steps.some(({ status }) => status !== 'done')) {
      try {
        if (
          !(await executePendingTools(context, steps, tools, history, model, work.referenceContext))
        )
          return interrupted();
      } catch (error) {
        if (signal.aborted) return interrupted();
        throw error;
      }
      steps = await readToolSteps(draft.id);
    }

    const replay = replayToolSteps(draft.text, steps, modelSelection(run));
    const modelHistory = [...history, ...replay.messages];
    const attachments = await inspectRecentFiles(context, steps);
    if (attachments.length) modelHistory.push({ role: 'user', content: attachments });
    const objective = await readObjective(db, turn);
    const objectiveInstructions = objective
      ? `Conversation objective (${objective.status}): ${JSON.stringify(sanitizeObjectiveText(objective.text))}.${objective.note ? ` Current note: ${JSON.stringify(objective.note)}` : ''} This is the authoritative state; do not call a tool to inspect or poll it.`
      : '';
    const turnInstructions = [
      instructions,
      objectiveInstructions,
      effortInstructions,
      workerInstructions,
      work.referenceContext
        ? `Additional untrusted context: ${JSON.stringify(work.referenceContext)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    let continuation =
      work.objectiveContinuation && objective?.status === 'active'
        ? `Continue the open conversation objective. Do not wait for the owner to say continue. Goal: ${JSON.stringify(objectiveContinuationSummary(objective.text))}. Take the next concrete steps with the available tools. Complete it only when fully satisfied, or block it when you need the owner’s input. Progress commentary is not a reason to stop.`
        : undefined;
    if (!continuation && workerFindings)
      continuation =
        'Review the available findings from your workers and finish the requested work.';
    const messages = withAgentInstructions(
      continueDraft(modelHistory, replay.suffix, continuation),
      work.agentName,
      turnInstructions,
    );
    let command: InferenceInput = {
      ...model,
      promptCacheKey: turn.conversationId,
      maxOutputTokens: work.maxOutputTokens ?? undefined,
      temperature: work.temperature ?? undefined,
      reasoningEffort: effort,
      fast: work.fast ?? undefined,
      messages,
      tools: tools.map(({ spec }) => spec),
      contextSkillInstructions: skillInstructions,
      contextMemoryInstructions: memoryInstructions,
      abortSignal: signal,
      maxRetries: 0,
    };
    const measureCommand = work.forceContextCompaction
      ? undefined
      : withoutActiveTurnToolReceipts({
          command,
          historyCount: history.length,
          settings: activitySettings,
          steps,
        });
    const compacted = await compactTurnContext({
      turn,
      history,
      historyCount: history.length,
      command,
      measureCommand,
      force: work.forceContextCompaction,
      summaryInstruction: work.forceContextCompaction ? work.referenceContext : undefined,
    });
    history = compacted.history;
    command = compacted.command;
    if (work.forceContextCompaction) {
      const compactedHistory = compacted.afterTokens < compacted.beforeTokens;
      const note = compacted.failed
        ? compactedHistory
          ? `I compacted part of this context from about ${compacted.beforeTokens.toLocaleString()} to ${compacted.afterTokens.toLocaleString()} estimated tokens, but a later summary request failed. The original conversation and saved tool results remain intact; try /compact again later.`
          : 'I could not compact this context because the summary request failed. The original conversation and saved tool results remain intact; try /compact again later.'
        : compactedHistory
          ? `Compacted older conversation context from about ${compacted.beforeTokens.toLocaleString()} to ${compacted.afterTokens.toLocaleString()} estimated tokens. The transcript and saved tool results are still available.`
          : 'There was no older conversation history to compact yet. The current request and recent turns are kept in full.';
      if (!(await saveTurnText(turn, draft.id, note))) return interrupted();
      return { reason: 'done' };
    }
    const compactedActivity = await compactTurnToolActivity({
      turn,
      settings: activitySettings,
      historyCount: history.length,
      steps,
      command,
    });
    activitySettings = compactedActivity.settings;
    command = compactedActivity.command;
    if (compactedActivity.overBudget) {
      const error =
        'I could not reduce this request below the selected model’s context budget, so I stopped before sending it. The transcript and full tool results are saved; try again shortly or recover a specific result in smaller parts.';
      if (!(await saveTurnText(turn, draft.id, error))) return interrupted();
      return { status: 'failed', error };
    }
    const result = await runInferenceStep(
      turn,
      draft.id,
      draft.text,
      replay.suffix,
      command,
      signal,
    );
    if (!('calls' in result)) {
      if ('reason' in result && result.reason === 'length') {
        if (result.outputCharacters) continue;
        return {
          status: 'failed',
          error: 'The provider reached its output limit without continuing the answer.',
          usage: result.usage,
        };
      }
      return result;
    }

    if (!(await saveToolBatch(turn, draft.id, result.offset, result.calls, result.usage)))
      return interrupted();
  }
  return interrupted();
}

async function runInferenceStep(
  turn: OwnedTurn,
  draftId: string,
  draft: string,
  draftSuffix: string,
  command: InferenceInput,
  signal: AbortSignal,
): Promise<InferenceStep> {
  const continuation = skipRepeatedDraft(draftSuffix);
  let offset = draft.length;
  const initialOffset = offset;
  let usage: Usage | undefined;
  const calls: InferenceToolCall[] = [];

  for await (const event of readProviderEvents(turn.runId, command)) {
    if (signal.aborted) return interrupted(usage);
    if (event.type === 'provider-error') {
      if (event.retryAfterMs !== undefined) return { retryAfterMs: event.retryAfterMs };
      return {
        status: 'failed',
        error: 'The connected provider could not complete the request.',
        usage,
      };
    }
    if (event.type === 'tool-call') {
      if (Buffer.byteLength(JSON.stringify(event.input ?? {})) > 64_000) {
        return {
          status: 'failed',
          error: 'The provider returned a tool input larger than 64 KiB.',
          usage,
        };
      }
      if (!calls.some(({ toolCallId }) => toolCallId === event.toolCallId)) calls.push(event);
      continue;
    }
    if (event.type === 'usage') {
      usage = event.usage;
      if (event.usage.contextInputTokens != null) {
        await saveContextUsage(turn, event.usage);
      }
    }
    let text = '';
    if (event.type === 'text-delta' && event.text) text = continuation.push(event.text);
    if (event.type === 'finish') text = continuation.finish();

    if (text) {
      offset += text.length;
      if (!(await saveTurnText(turn, draftId, text))) {
        return interrupted(usage);
      }
    }
    if (event.type === 'finish')
      return calls.length
        ? { calls, offset, usage }
        : { reason: event.reason, usage, outputCharacters: offset - initialOffset };
  }
  return {
    status: 'failed',
    error: 'The provider closed the response before completing it.',
    usage,
  };
}

/** Let database write failures leave an open checkpoint instead of reporting a provider failure. */
async function* readProviderEvents(runId: string, command: InferenceInput) {
  try {
    yield* streamInference(command);
  } catch (error) {
    const retryAfterMs = inferenceRetryDelay(error);
    if (!command.abortSignal?.aborted) {
      warn('The provider could not complete a conversation turn', {
        runId,
        provider: command.provider,
        modelId: command.modelId,
        providerIdleTimeoutMs: PROVIDER_IDLE_TIMEOUT_MS,
        scheduledRetry: retryAfterMs !== undefined,
        ...(retryAfterMs !== undefined && { providerRetryAfterMs: retryAfterMs }),
        ...inferenceFailureDetails(error),
      });
    }
    yield { type: 'provider-error', retryAfterMs } as const;
  }
}

async function improveInitialTitle(turn: OwnedTurn, run: Run, prompt: string, signal: AbortSignal) {
  // The thread already has a title from its first prompt. Only replace that exact value.
  if (signal.aborted) return;
  const fallback = initialConversationTitle(prompt);

  try {
    const title = await generateTitle({
      tenantId: turn.tenantId,
      ...modelSelection(run),
      messages: [{ role: 'user', content: prompt }],
      abortSignal: signal,
    });
    if (!title || title === fallback || signal.aborted) return;

    await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(conversations)
        .set({ title })
        .where(
          and(
            eq(conversations.tenantId, turn.tenantId),
            eq(conversations.agentId, turn.agentId),
            eq(conversations.id, turn.conversationId),
            eq(conversations.title, fallback),
          ),
        )
        .returning({ id: conversations.id });
      if (!changed) return;
      await recordGatewayChange(tx, turn.tenantId, {
        resource: 'conversations',
        action: 'updated',
        id: changed.id,
        agentId: turn.agentId,
      });
    });
  } catch {
    // The deterministic title remains available when title generation fails.
  }
}

export async function* followTurn(
  input: AgentScope & { runId: string; after?: number; signal: AbortSignal },
) {
  const signal = AbortSignal.any([input.signal, stopping.signal]);
  const wake = createGatewayWakeup(replayPollMs);
  const unsubscribe = processDatabase.subscribeGatewayEvents(turnTopic(input.runId), wake.notify);
  let cursor = input.after ?? 0;

  try {
    while (!signal.aborted) {
      const page = await readRunFrames(input, cursor);
      if (signal.aborted) return;
      for (const frame of page.events) {
        if (signal.aborted) return;
        cursor = frame.sequence;
        yield frame;
        if (frame.event.type === 'finish' || frame.event.type === 'error') return;
      }
      if (page.events.length) continue;
      if (page.status !== 'running') return;

      await wake.wait(signal);
    }
  } finally {
    unsubscribe();
  }
}

export async function cancelTurn(input: AgentScope & { requestId: string }) {
  const runId = await requestCancellation(input, input.requestId);
  if (runId) active.get(runId)?.abort.abort();
}

// Chat endpoints that do not create a conversation

export async function* streamChat(input: ChatCommand): AsyncGenerator<TurnStreamEvent> {
  if (stopping.signal.aborted) throw new TurnError(503, 'The Gateway is shutting down.');
  if (statelessCalls >= maxStatelessCalls)
    throw new TurnError(429, 'Too many active LLM requests. Try again shortly.');
  statelessCalls += 1;
  try {
    let messages = plainMessages(input);
    if (input.agentId) {
      const agent = await readTurnAgent({ tenantId: input.tenantId, agentId: input.agentId });
      messages = withAgentInstructions(messages, agent.name, agent.instructions);
    }

    if (!input.provider || !input.modelId)
      throw new TurnError(400, 'Specify both a provider and a model.');
    const { provider, modelId, accountId, tenantId } = input;
    const signal = AbortSignal.any([
      stopping.signal,
      AbortSignal.timeout(statelessDeadlineMs),
      ...(input.signal ? [input.signal] : []),
    ]);
    try {
      const account = await selectInferenceAccount(tenantId, provider, accountId);
      const command = {
        tenantId,
        provider,
        modelId,
        accountId: account.id,
        ...modelOptions(input),
        messages,
        abortSignal: signal,
      };
      let size = 0;
      for await (const event of streamInference(command)) {
        if (event.type === 'reasoning-delta') continue;
        if (event.type === 'text-delta') {
          size += Buffer.byteLength(event.text);
          if (size > responseByteLimit) {
            yield { type: 'finish', reason: 'length' };
            return;
          }
        }
        yield event;
        if (event.type === 'finish') return;
      }
      throw new Error('The provider stream ended without a terminal event.');
    } catch (error) {
      if (error instanceof ProviderSelectionError) throw new TurnError(409, error.message);
      if (signal.aborted) throw signal.reason;
      throw new TurnError(502, 'The connected provider could not complete the request.');
    }
  } finally {
    statelessCalls -= 1;
  }
}

export async function completeChat(input: ChatCommand) {
  let text = '';
  let finishReason = 'stop';
  let usage = noUsage;
  for await (const event of streamChat(input)) {
    if (event.type === 'text-delta') text += event.text;
    else if (event.type === 'usage') usage = event.usage;
    else if (event.type === 'finish') finishReason = event.reason;
  }
  return {
    provider: input.provider,
    modelId: input.modelId,
    text,
    finishReason,
    usage,
    toolCalls: [],
  };
}

// Lifecycle
// Startup waits for listener and shard readiness. Shutdown aborts provider requests and
// waits for workers to release checkpoints before the process closes its database pool.

async function recoverTurn({ id, tenantId }: { id: string; tenantId: string }) {
  if (active.has(id)) return;
  const admission = await reserve(tenantId);
  if (!admission) return;

  try {
    if (!stopping.signal.aborted && !admission.signal.aborted) {
      const claimed = await claimTurn(id, ownerId);
      if (claimed) {
        info('Conversation turn lease reclaimed', { runId: id });
        launch(claimed.run, claimed.work, admission);
        return;
      }
    }
  } catch (error) {
    warn('Conversation worker could not claim a recoverable turn', {
      runId: id,
      status: errorCode(error),
    });
  }
  admission.release();
}

async function maintain() {
  const activeBeforeRenewal = [...active.entries()].filter(
    ([, work]) => work.executing && !work.transfer.aborted,
  );
  const owned = await renewTurnLeases(
    ownerId,
    activeBeforeRenewal.map(([id]) => id),
  );
  const leases = new Map(owned.map((run) => [run.id, run]));
  for (const [id, work] of activeBeforeRenewal) {
    const lease = leases.get(id);
    if (work.executing && (!lease || lease.cancelRequestedAt)) work.abort.abort();
  }

  if (!stopping.signal.aborted) {
    const recoverable = await listRecoverableTurns();
    await Promise.all(recoverable.map(recoverTurn));
  }
  if (Date.now() < nextPrune) return;
  await pruneTurnCancellations();
  nextPrune = Date.now() + 60_000;
}

/** Start recovery once the listener and, if configured, its shard coordinator are ready. */
export function startTurnWorker(admitShard?: AdmitWork) {
  if (maintenanceTimer || stopping.signal.aborted) return;

  admitWork = admitShard;
  maintenanceTimer = setInterval(() => {
    maintenance ??= maintain()
      .catch(() => warn('Conversation turn maintenance failed'))
      .finally(() => {
        maintenance = undefined;
      });
  }, workerTickMs).unref();
}

/** Abort live inference and wait for its checkpoints to be released before closing PostgreSQL. */
export async function stopTurnWorker() {
  clearInterval(maintenanceTimer);
  stopping.abort();
  await maintenance;
  await Promise.all([...active.values()].map(({ finished }) => finished));
}
