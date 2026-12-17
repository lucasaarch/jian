import type { InferenceEvent, InferenceInput } from '#gateway/features/inference/types.js';

type InferenceStream = (input: InferenceInput) => AsyncIterable<InferenceEvent>;

function isApproval(decision: string) {
  return decision.trim().toUpperCase() === 'ALLOW';
}

/** Fail closed on provider errors while preserving explicit caller cancellation. */
export async function authorizeFromModel(
  infer: InferenceStream,
  input: InferenceInput,
  callerSignal?: AbortSignal,
) {
  let decision = '';

  try {
    for await (const event of infer(input)) {
      if (event.type === 'text-delta') decision += event.text;
      if (event.type === 'finish') return isApproval(decision);
    }
  } catch {
    callerSignal?.throwIfAborted();
  }

  return false;
}
