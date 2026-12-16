/**
 * Execute a batch already checkpointed in PostgreSQL. Pending calls can be
 * started after authorization. Recovery can wait for a running browser command's
 * receipt, but must treat any other running call as interrupted with an unknown
 * outcome. The next provider request only runs after every call has a result.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { recoverWorkerCall } from '#gateway/features/autonomy/workers.js';
import { ChannelError } from '#gateway/features/channels/protocol.js';
import { JianCloudError } from '#gateway/features/cloud/cloud.js';
import {
  beginTool,
  finishTool,
  readToolStep,
  type SavedToolCall,
  type ToolOutcome,
} from '#gateway/features/conversations/tool-steps.js';
import { type OwnedTurn, readTurnControl } from '#gateway/features/conversations/turn-state.js';
import type { InferenceInput, InferenceMessage } from '#gateway/features/inference/types.js';
import { previewByteLimit, previewTools } from '#gateway/features/media/inspection.js';
import { recoverGeneratedFile } from '#gateway/features/media/storage.js';
import { MediaConfigurationError } from '#gateway/features/media/types.js';
import { MemoryError } from '#gateway/features/memories/memories.js';
import {
  ScheduleLimitError,
  ScheduleNotFoundError,
  ScheduleValidationError,
} from '#gateway/features/schedules/protocol.js';
import { WorkspaceError } from '#gateway/features/workspace/files.js';
import { authorizeTool } from './guardrail.js';
import type { RuntimeTool, ToolContext } from './tools.js';

type Model = Pick<InferenceInput, 'tenantId' | 'provider' | 'accountId' | 'modelId'>;
type Execution = ToolContext & OwnedTurn;
type Observation = { name: string; output: unknown };
type AuthorizationContext = {
  history: InferenceMessage[];
  observations: Observation[];
  reference: string | null;
};
type ResolvedTool = { outcome: ToolOutcome; recorded?: boolean };

const failed = (error: string): ToolOutcome => ({ output: { error }, isError: true });

function checkedOutput(value: unknown): ToolOutcome {
  const json = JSON.stringify(value ?? null);
  if (Buffer.byteLength(json) > 64_000) return failed('The tool result exceeded the output limit.');

  const output: unknown = JSON.parse(json);
  const isError = typeof output === 'object' && output !== null && 'error' in output;
  return { output, isError };
}

async function waitForBrowser(id: string, signal: AbortSignal): Promise<ResolvedTool> {
  for (;;) {
    signal.throwIfAborted();
    const call = await readToolStep(id);
    if (!call) return { outcome: failed('The saved browser request is unavailable.') };
    if (call.status === 'done')
      return { outcome: { output: call.output, isError: call.isError }, recorded: true };
    if (!call.browserDeadline || call.browserDeadline.getTime() <= Date.now()) {
      return { outcome: failed('The Desktop did not answer the browser request in time.') };
    }
    await delay(250, undefined, { signal });
  }
}

async function startPendingTool(
  context: Execution,
  call: SavedToolCall,
  tool: RuntimeTool | undefined,
  model: Model,
  authorization: AuthorizationContext,
  remainingPreviewBytes: number,
): Promise<ResolvedTool | null> {
  const invocation = tool?.prepare(call.input);
  const allowed =
    !tool ||
    !invocation?.requiresAuthorization ||
    (await readTurnControl(context)).protection === 'full' ||
    (await authorizeTool(
      { ...model, abortSignal: context.signal },
      authorization.history,
      { name: call.name, input: invocation.input, description: tool.spec.description },
      authorization.observations,
      authorization.reference,
    ));
  const command =
    invocation && allowed && 'browserCommand' in invocation
      ? invocation.browserCommand()
      : undefined;

  // The worker can lose its lease while evaluating authorization. Check the
  // lease and persist the start before doing anything that could have an effect.
  if (!(await beginTool(context, call, command))) return null;
  context.signal.throwIfAborted();

  if (!tool) return { outcome: failed('This tool is unavailable in the current conversation.') };
  if (!invocation) return { outcome: failed('The tool arguments do not match its schema.') };
  if (!allowed) {
    return {
      outcome: failed('GuardRail rejected this action. User authorization could not be verified.'),
    };
  }
  if ('browserCommand' in invocation) return waitForBrowser(call.id, context.signal);

  try {
    return {
      outcome: checkedOutput(
        await invocation.execute({ ...context, toolId: call.id, remainingPreviewBytes }),
      ),
    };
  } catch (error) {
    context.signal.throwIfAborted();
    const known =
      error instanceof MemoryError ||
      error instanceof WorkspaceError ||
      error instanceof MediaConfigurationError ||
      error instanceof ChannelError ||
      error instanceof ScheduleLimitError ||
      error instanceof ScheduleNotFoundError ||
      error instanceof ScheduleValidationError ||
      error instanceof JianCloudError;
    return {
      outcome: failed(
        known
          ? error.message
          : 'The tool could not complete the action. Verify its state before retrying.',
      ),
    };
  }
}

async function recoverStartedTool(
  context: Execution,
  call: SavedToolCall,
  tool: RuntimeTool | undefined,
): Promise<ResolvedTool> {
  if (call.browserDeadline) return waitForBrowser(call.id, context.signal);
  if (call.name === 'generate_image' || call.name === 'generate_speech') {
    const saved = await recoverGeneratedFile(context, call.id);
    if (saved) return { outcome: checkedOutput(saved) };
  }
  if (call.name === 'spawn_subagent' || call.name === 'delegate_analysis') {
    const recovered = await recoverWorkerCall(context, call.id, call.name === 'delegate_analysis');
    if (recovered) return { outcome: checkedOutput(recovered) };
  }
  if (call.name === 'wait_subagent') {
    const read = tool?.prepare(call.input);
    if (read && !read.requiresAuthorization && 'execute' in read)
      return { outcome: checkedOutput(await read.execute({ ...context, toolId: call.id })) };
  }
  return {
    outcome: failed(
      'The tool was interrupted after it started. Verify its outcome before retrying.',
    ),
  };
}

export async function executePendingTools(
  context: Execution,
  calls: SavedToolCall[],
  tools: readonly RuntimeTool[],
  history: InferenceMessage[],
  model: Model,
  reference: string | null,
) {
  const observations: Observation[] = calls
    .filter(({ status }) => status === 'done')
    .map(({ name, output }) => ({ name, output }));
  const previewBytesByStep = new Map<number, number>();
  function countPreview(call: SavedToolCall, output: unknown) {
    if (
      !previewTools.has(call.name) ||
      !output ||
      typeof output !== 'object' ||
      !('previewBytes' in output) ||
      typeof output.previewBytes !== 'number'
    )
      return;
    previewBytesByStep.set(
      call.step,
      (previewBytesByStep.get(call.step) ?? 0) + output.previewBytes,
    );
  }
  for (const call of calls) {
    if (call.status === 'done') {
      countPreview(call, call.output);
      continue;
    }
    context.signal.throwIfAborted();

    const tool = tools.find(({ spec }) => spec.name === call.name);
    let resolved: ResolvedTool | null;
    if (call.status === 'running') {
      resolved = await recoverStartedTool(context, call, tool);
    } else {
      resolved = await startPendingTool(
        context,
        call,
        tool,
        model,
        { history, observations, reference },
        previewByteLimit - (previewBytesByStep.get(call.step) ?? 0),
      );
    }
    context.signal.throwIfAborted();
    if (!resolved) return false;
    if (!resolved.recorded && !(await finishTool(context, call.id, resolved.outcome))) return false;
    observations.push({ name: call.name, output: resolved.outcome.output });
    countPreview(call, resolved.outcome.output);
  }
  return true;
}
