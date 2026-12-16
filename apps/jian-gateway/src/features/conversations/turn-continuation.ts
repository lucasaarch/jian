/** Rebuild a plain inference request using the assistant draft already visible to clients. */
import type { InferenceMessage } from '#gateway/features/inference/types.js';

const continuationRequest =
  'Continue your interrupted answer from the exact point where it ends. ' +
  'Return only the continuation, preserving spacing and Markdown. Do not repeat the draft.';

export function continueDraft(
  history: InferenceMessage[],
  draft: string,
  next = continuationRequest,
): InferenceMessage[] {
  if (!draft) return history;

  // End with a user message so this also works with providers that reject assistant prefills.
  return [...history, { role: 'assistant', content: draft }, { role: 'user', content: next }];
}

/** Drop a verbatim replay of the whole draft, even when the provider changes chunk boundaries. */
export function skipRepeatedDraft(draft: string) {
  let matched = 0;
  let comparing = Boolean(draft);

  return {
    push(text: string) {
      if (!comparing) return text;

      const remaining = draft.length - matched;
      if (text.length < remaining && draft.startsWith(text, matched)) {
        matched += text.length;
        return '';
      }

      comparing = false;
      if (text.length >= remaining && text.startsWith(draft.slice(matched))) {
        return text.slice(remaining);
      }
      return draft.slice(0, matched) + text;
    },
    finish() {
      return comparing ? draft.slice(0, matched) : '';
    },
  };
}
