import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import type { ChatMessage, LlmToolSpec, RuntimeModelLimits } from '#gateway/core/llm/ports.js';

export const DEFAULT_OUTPUT_TOKENS = 8_192;
const INPUT_MARGIN = 1.15;

export class ContextBudgetError extends InvalidChatRequestError {
  constructor(message: string) {
    super(message);
    this.name = 'ContextBudgetError';
  }
}

// Image data is decoded by the provider. Reserve a per-image allowance instead
// of counting the base64 transport string as text. Request byte limits still apply.
const IMAGE_TOKEN_ALLOWANCE = 4096;

function estimateTokens(value: ChatMessage | LlmToolSpec): number {
  if ('role' in value && value.role === 'user' && Array.isArray(value.content)) {
    let images = 0;
    const content = value.content.map((part) => {
      if (part.type !== 'image') return part;
      images++;
      return { ...part, data: '' };
    });
    return (
      images * IMAGE_TOKEN_ALLOWANCE +
      Math.ceil(Buffer.byteLength(JSON.stringify({ ...value, content })) / 4)
    );
  }
  return Math.ceil(Buffer.byteLength(JSON.stringify(value)) / 4);
}

/** Marks boundaries that cannot split a tool call from the result that answers it. */
function toolBoundaries(groups: ChatMessage[][]) {
  const joined = new Set<number>();
  const pending = new Map<string, number>();
  let discardThrough = -1;
  for (const [index, messages] of groups.entries()) {
    for (const { content } of messages) {
      if (typeof content === 'string') continue;
      for (const part of content) {
        if (part.type !== 'tool-call' && part.type !== 'tool-result') continue;
        const key = JSON.stringify([part.toolName, part.toolCallId]);
        const start = pending.get(key);
        if (part.type === 'tool-call') {
          if (start !== undefined) {
            discardThrough = Math.max(discardThrough, start);
            for (let boundary = start; boundary < index; boundary++) joined.add(boundary);
          }
          pending.set(key, index);
        } else if (start === undefined) {
          discardThrough = Math.max(discardThrough, index);
        } else {
          for (let boundary = start; boundary < index; boundary++) joined.add(boundary);
          pending.delete(key);
        }
      }
    }
  }
  for (const index of pending.values()) discardThrough = Math.max(discardThrough, index);
  return { joined, discardThrough };
}

export function fitAgentContext({
  instructions,
  history,
  current,
  tools,
  limits,
  requestedOutputTokens,
}: {
  instructions: ChatMessage[];
  history: ChatMessage[][];
  current: ChatMessage[];
  tools: readonly LlmToolSpec[];
  limits: RuntimeModelLimits;
  requestedOutputTokens?: number;
}): { messages: ChatMessage[]; maxOutputTokens: number; droppedHistoryRuns: number } {
  const window = limits.contextWindow;
  if (window === undefined || window < 2) {
    return {
      messages: [...instructions, ...history.flat(), ...current],
      maxOutputTokens: requestedOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
      droppedHistoryRuns: 0,
    };
  }
  const requested =
    requestedOutputTokens ?? Math.min(DEFAULT_OUTPUT_TOKENS, Math.floor(window / 2));
  const maxOutputTokens = Math.min(requested, limits.maxOutputTokens ?? window - 1, window - 1);
  const inputBudget = Math.floor((window - maxOutputTokens) / INPUT_MARGIN);
  const groups = [...history, current];
  const { joined, discardThrough } = toolBoundaries(groups);
  const groupCosts = groups.map((messages) =>
    messages.reduce((sum, message) => sum + estimateTokens(message), 0),
  );
  let inputTokens =
    [...instructions, ...tools].reduce((sum, value) => sum + estimateTokens(value), 0) +
    groupCosts.reduce((sum, tokens) => sum + tokens, 0);
  let first = 0;
  while (
    first < history.length &&
    (first <= discardThrough || joined.has(first - 1) || inputTokens > inputBudget)
  ) {
    inputTokens -= groupCosts[first] ?? 0;
    first += 1;
  }
  if (first <= discardThrough || joined.has(first - 1)) {
    throw new ContextBudgetError(
      'The current tool exchange cannot be replayed with its full context.',
    );
  }
  if (inputTokens > inputBudget) {
    const hasToolExchange = current.some(
      ({ content }) =>
        Array.isArray(content) &&
        content.some(({ type }) => type === 'tool-call' || type === 'tool-result'),
    );
    throw new ContextBudgetError(
      hasToolExchange
        ? 'The current tool exchange is too large for the selected model.'
        : 'The current input is too large for the selected model.',
    );
  }
  return {
    messages: [...instructions, ...groups.slice(first).flat()],
    maxOutputTokens,
    droppedHistoryRuns: first,
  };
}
