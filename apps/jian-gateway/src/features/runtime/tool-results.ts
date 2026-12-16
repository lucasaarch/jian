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

export const failed = (error: string): ToolOutcome => ({ output: { error }, isError: true });

export function checkedOutput(value: unknown): ToolOutcome {
  const json = JSON.stringify(value ?? null);
  if (Buffer.byteLength(json) > 64_000) return failed('The tool result exceeded the output limit.');

  const output: unknown = JSON.parse(json);
  const isError = typeof output === 'object' && output !== null && 'error' in output;
  return { output, isError };
}

export async function captureToolOutcome(signal: AbortSignal, execute: () => unknown) {
  signal.throwIfAborted();
  try {
    const output = await execute();
    signal.throwIfAborted();
    return checkedOutput(output);
  } catch (error) {
    signal.throwIfAborted();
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
