/**
 * Convert tool output into a bounded, model-visible result. Share the same
 * failure policy across conversation turns and worker tools. Unknown exceptions
 * may include credentials or local paths and must not enter the conversation.
 */
import { ChannelError } from '#gateway/features/channels/protocol.js';
import { JianCloudError } from '#gateway/features/cloud/cloud.js';
import type { ToolOutcome } from '#gateway/features/conversations/tool-steps.js';
import { MediaConfigurationError } from '#gateway/features/media/types.js';
import { MemoryError } from '#gateway/features/memories/memories.js';
import {
  ScheduleLimitError,
  ScheduleNotFoundError,
  ScheduleValidationError,
} from '#gateway/features/schedules/protocol.js';
import { WorkspaceError } from '#gateway/features/workspace/files.js';
import * as log from '#gateway/logger.js';
import { toolResultByteLimit } from './tool-output.js';

export const failed = (error: string): ToolOutcome => ({ output: { error }, isError: true });

export function checkedOutput(value: unknown): ToolOutcome {
  const json = JSON.stringify(value ?? null);
  if (Buffer.byteLength(json) > toolResultByteLimit)
    return failed('The tool result exceeded the output limit.');

  const output: unknown = JSON.parse(json);
  const isError = typeof output === 'object' && output !== null && 'error' in output;
  return { output, isError };
}

type ToolFailureContext = {
  runId?: string;
  toolCallId?: string;
  toolName?: string;
};

function errorDetails(error: unknown) {
  if (!(error instanceof Error)) return { errorName: typeof error };

  const codedError = error as NodeJS.ErrnoException;
  // Tool exceptions may contain credentials or workspace paths; logs need the
  // failure details, but should never retain private filesystem locations.
  const errorMessage = error.message
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g,
      '[redacted]',
    )
    .replace(/([?&](?:token|key|secret|code|password)=)[^&#\s]+/gi, '$1[redacted]')
    .replace(
      /(^|[\s('"(])(?:\\\\|\/|[A-Za-z]:\\)(?:[^/\\\s:'"()]+[/\\])*[^/\\\s:'"()]*/g,
      '$1<path>',
    )
    .slice(0, 500);

  return {
    errorName: error.name,
    errorMessage,
    ...(typeof codedError.code === 'string' ? { errorCode: codedError.code } : {}),
    ...(typeof codedError.syscall === 'string' ? { syscall: codedError.syscall } : {}),
  };
}

/** Record a nested tool failure that is returned as data to a parent tool. */
export function reportToolFailure(error: unknown, context: ToolFailureContext = {}) {
  log.warn('Tool execution failed', { ...context, ...errorDetails(error) });
}

export async function captureToolOutcome(
  signal: AbortSignal,
  execute: () => unknown,
  context: ToolFailureContext = {},
) {
  signal.throwIfAborted();
  try {
    const output = await execute();
    signal.throwIfAborted();
    return checkedOutput(output);
  } catch (error) {
    signal.throwIfAborted();
    reportToolFailure(error, context);

    const known =
      error instanceof MemoryError ||
      error instanceof WorkspaceError ||
      error instanceof MediaConfigurationError ||
      error instanceof ChannelError ||
      error instanceof ScheduleLimitError ||
      error instanceof ScheduleNotFoundError ||
      error instanceof ScheduleValidationError ||
      error instanceof JianCloudError;
    return failed(
      known
        ? error.message
        : 'The tool could not complete the action. Verify its state before retrying.',
    );
  }
}
