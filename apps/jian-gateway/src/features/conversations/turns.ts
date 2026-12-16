/**
 * Executes plain chat turns for the Gateway. The HTTP connection only follows the
 * persisted journal. When a client disconnects, the worker keeps writing to that
 * journal so another connection can replay the same turn without a second request
 * to the provider. Explicit Stop cancels worker execution and preserves recorded text.
 *
 * A turn may contain multiple provider calls. A follow-up accepted during one call
 * enters the next segment in the same run, after the current answer and before the
 * next provider request. Turn state coordinates the transaction at that boundary.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Database } from '#gateway/database/default.js';
import { createGatewayWakeup } from '#gateway/database/notifications.js';
import type {
  ConversationControlAction,
  TurnChatBody,
  TurnStartBody,
  TurnStreamEvent,
} from '#gateway/features/conversations/turn-protocol.js';
import {
  type AgentScope,
  admitTurn,
  type ConversationScope,
  type OwnedTurn,
  pruneTurnCancellations,
  readRunFrames,
  readTurnAgent,
  readTurnControl,
  readTurnHistory,
  recoverExpiredTurns,
  renewTurnLeases,
  requestCancellation,
  requireReadableRun,
  type SegmentResult,
  saveTurnText,
  settleSegment,
  type TurnAdmission,
  TurnError,
  turnTopic,
  updateTurnControl,
} from '#gateway/features/conversations/turn-state.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import type { createInference } from '#gateway/features/inference/runner.js';
import type { InferenceInput } from '#gateway/features/inference/types.js';
import { ProviderSelectionError } from '#gateway/features/providers/accounts.js';
import { warn } from '#gateway/logger.js';
import { conversations } from '#gateway/schema.js';

type Inference = ReturnType<typeof createInference>;
type Message = InferenceInput['messages'][number];
type Usage = Extract<TurnStreamEvent, { type: 'usage' }>['usage'];
type RunWork = NonNullable<Awaited<ReturnType<typeof admitTurn>>['work']>;
type ActiveWork = { abort: AbortController; finished: Promise<void>; executing: boolean };
type ChatCommand = TurnChatBody & { tenantId: string; agentId?: string; signal?: AbortSignal };

const workerTickMs = 2_000;
const replayPollMs = 1_000;
const inferenceDeadlineMs = 5 * 60_000;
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

function plainMessages(input: TurnStartBody | TurnChatBody): Message[] {
  if (input.tools?.length || ('runtimeTools' in input && input.runtimeTools?.length)) {
    throw new TurnError(400, 'Tools are unavailable for this chat endpoint.');
  }
  if (input.reasoningEffort === 'ultra') {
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

export function createTurns(database: Database, inference: Inference) {
  const { db } = database;
  const ownerId = randomUUID();
  const stopping = new AbortController();
  const active = new Map<string, ActiveWork>();
  let maintenance: Promise<void> | undefined;
  let maintenanceTimer: NodeJS.Timeout | undefined;
  let nextPrune = 0;
  let statelessCalls = 0;

  // Durable chat execution

  async function start(input: TurnAdmission) {
    if (stopping.signal.aborted) throw new TurnError(503, 'The Gateway is shutting down.');
    const entries = plainMessages(input);
    if (entries.at(-1)?.role !== 'user')
      throw new TurnError(400, 'End a conversation turn with a user message.');
    const last = entries.at(-1)?.content;
    if (typeof last === 'string' && !last.trim())
      throw new TurnError(400, 'Enter a message before sending.');

    const { run, work } = await admitTurn(db, ownerId, input, entries);
    if (work) {
      const turn = {
        tenantId: run.tenantId,
        agentId: run.agentId,
        conversationId: run.conversationId,
        runId: run.id,
        ownerId,
      };
      const abort = new AbortController();
      const finished = execute(turn, input, work, abort.signal, () => {
        const entry = active.get(run.id);
        if (entry) entry.executing = false;
      })
        .catch((error: unknown) => {
          warn('A conversation turn could not be finalized', {
            runId: turn.runId,
            status: errorCode(error),
          });
        })
        .finally(() => active.delete(run.id));
      active.set(run.id, { abort, finished, executing: true });
    }

    return { runId: run.id, conversationId: run.conversationId };
  }

  async function execute(
    turn: OwnedTurn,
    input: TurnAdmission,
    work: RunWork,
    abort: AbortSignal,
    didSettle: () => void,
  ) {
    const signal = AbortSignal.any([
      abort,
      stopping.signal,
      AbortSignal.timeout(inferenceDeadlineMs),
    ]);
    let draftId = work.draftId;

    for (;;) {
      const result = await runSegment(turn, input, work, draftId, signal);
      const settled = await settleSegment(db, turn, result);
      if (!settled.draftId) {
        didSettle();
        if (settled.completed && work.autoTitle) await improveInitialTitle(turn, work, signal);
        return;
      }
      draftId = settled.draftId;
    }
  }

  async function runSegment(
    turn: OwnedTurn,
    input: TurnAdmission,
    work: RunWork,
    draftId: string,
    signal: AbortSignal,
  ): Promise<SegmentResult> {
    let usage: Usage | undefined;
    let size = 0;
    try {
      signal.throwIfAborted();
      const history = await readTurnHistory(db, turn);
      const messages = withAgentInstructions(history, work.agentName, work.instructions);
      const command = {
        tenantId: turn.tenantId,
        ...work.selection,
        ...modelOptions(input),
        messages,
        abortSignal: signal,
      };

      for await (const event of inference.stream(command)) {
        signal.throwIfAborted();
        if (event.type === 'usage') usage = event.usage;
        if (event.type === 'finish') return { reason: event.reason, usage };
        if (event.type !== 'text-delta' || !event.text) continue;

        size += Buffer.byteLength(event.text);
        if (size > responseByteLimit) return { reason: 'length', usage };
        if (!(await saveTurnText(db, turn, draftId, event.text))) {
          return { status: 'interrupted', error: 'The turn was interrupted.', usage };
        }
      }
      return {
        status: 'failed',
        error: 'The provider closed the response before completing it.',
        usage,
      };
    } catch (error) {
      if (signal.aborted)
        return { status: 'interrupted', error: 'The turn was interrupted.', usage };
      warn('The provider could not complete a conversation turn', {
        runId: turn.runId,
        status: errorCode(error),
      });
      return {
        status: 'failed',
        error: 'The connected provider could not complete the request.',
        usage,
      };
    }
  }

  async function improveInitialTitle(turn: OwnedTurn, work: RunWork, signal: AbortSignal) {
    // The thread already has a title from its first prompt. Only replace that exact value.
    const initial = work.autoTitle;
    if (!initial || signal.aborted) return;

    try {
      const title = await inference.generateTitle({
        tenantId: turn.tenantId,
        ...work.selection,
        messages: [{ role: 'user', content: initial.prompt }],
        abortSignal: signal,
      });
      if (!title || title === initial.fallback || signal.aborted) return;

      await db.transaction(async (tx) => {
        const [changed] = await tx
          .update(conversations)
          .set({ title })
          .where(
            and(
              eq(conversations.tenantId, turn.tenantId),
              eq(conversations.agentId, turn.agentId),
              eq(conversations.id, turn.conversationId),
              eq(conversations.title, initial.fallback),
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

  async function* follow(
    input: AgentScope & { runId: string; after?: number; signal: AbortSignal },
  ) {
    const signal = AbortSignal.any([input.signal, stopping.signal]);
    const wake = createGatewayWakeup(replayPollMs);
    const unsubscribe = database.subscribeGatewayEvents(turnTopic(input.runId), wake.notify);
    let cursor = input.after ?? 0;

    try {
      while (!signal.aborted) {
        const page = await readRunFrames(db, input, cursor);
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

  async function cancel(input: AgentScope & { requestId: string }) {
    const runId = await requestCancellation(db, input, input.requestId);
    if (runId) active.get(runId)?.abort.abort();
  }

  // Chat endpoints that do not create a conversation

  async function* streamChat(input: ChatCommand): AsyncGenerator<TurnStreamEvent> {
    if (stopping.signal.aborted) throw new TurnError(503, 'The Gateway is shutting down.');
    if (statelessCalls >= maxStatelessCalls)
      throw new TurnError(429, 'Too many active LLM requests. Try again shortly.');
    statelessCalls += 1;
    try {
      let messages = plainMessages(input);
      if (input.agentId) {
        const agent = await readTurnAgent(db, { tenantId: input.tenantId, agentId: input.agentId });
        messages = withAgentInstructions(messages, agent.name, agent.instructions);
      }

      if (!input.provider || !input.modelId)
        throw new TurnError(400, 'Specify both a provider and a model.');
      const { provider, modelId, accountId, tenantId } = input;
      const signal = AbortSignal.any([
        stopping.signal,
        AbortSignal.timeout(inferenceDeadlineMs),
        ...(input.signal ? [input.signal] : []),
      ]);
      try {
        const account = await inference.selectAccount(tenantId, provider, accountId);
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
        for await (const event of inference.stream(command)) {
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

  async function complete(input: ChatCommand) {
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

  async function maintain() {
    const activeBeforeRenewal = [...active.entries()].filter(([, work]) => work.executing);
    const owned = await renewTurnLeases(
      db,
      ownerId,
      activeBeforeRenewal.map(([id]) => id),
    );
    const leases = new Map(owned.map((run) => [run.id, run]));
    for (const [id, work] of activeBeforeRenewal) {
      const lease = leases.get(id);
      if (work.executing && (!lease || lease.cancelRequestedAt)) work.abort.abort();
    }

    await recoverExpiredTurns(db);
    if (Date.now() < nextPrune) return;
    await pruneTurnCancellations(db);
    nextPrune = Date.now() + 60_000;
  }

  return {
    start,
    follow,
    assertReadable: (scope: AgentScope & { runId: string }) => requireReadableRun(db, scope),
    cancel,
    readControl: (scope: ConversationScope) => readTurnControl(db, scope),
    updateControl: (scope: ConversationScope, action: ConversationControlAction) =>
      updateTurnControl(db, scope, action),
    streamChat,
    complete,
    startWorker() {
      maintenanceTimer = setInterval(() => {
        maintenance ??= maintain()
          .catch(() => warn('Conversation turn maintenance failed'))
          .finally(() => {
            maintenance = undefined;
          });
      }, workerTickMs).unref();
    },
    async stop() {
      clearInterval(maintenanceTimer);
      stopping.abort();
      await maintenance;
      await Promise.all([...active.values()].map(({ finished }) => finished));
    },
  };
}
