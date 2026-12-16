/** Count the full provider prompt, including schemas and non-text attachments, before sending it. */
import {
  getEncoding,
  getEncodingNameForModel,
  type TiktokenEncoding,
  type TiktokenModel,
} from 'js-tiktoken';
import type { InferenceInput } from '#gateway/features/inference/types.js';

export const compactAtWindowRatio = 0.65;
export const summaryInputTokenLimit = 60_000;
export const summaryOutputTokens = 3_000;

/** Keep summary calls inside the selected model's actual context window. */
export function summaryBudget(contextWindow?: number) {
  const safeWindow = contextWindow ?? 16_000;
  const promptOverhead = 256;
  if (safeWindow <= promptOverhead * 2)
    throw new Error('The selected model context window is too small for safe compaction.');

  const outputTokens = Math.min(
    summaryOutputTokens,
    Math.floor(safeWindow * 0.08),
    Math.floor((safeWindow - promptOverhead) * 0.25),
  );
  return {
    inputTokens: Math.min(
      summaryInputTokenLimit,
      Math.floor(safeWindow * 0.5),
      safeWindow - outputTokens - promptOverhead,
    ),
    outputTokens,
  };
}

export type TokenCounter = (value: string) => number;
type PromptInput = InferenceInput;

const imageTokenEstimate = 8_192;
const fileTokenEstimate = 2_048;
const counters = new Map<string, TokenCounter>();

/** Use the provider tokenizer where known and a conservative byte count otherwise. */
export function tokenCounter(provider: string, modelId: string): TokenCounter {
  const key = `${provider}:${modelId}`;
  const cached = counters.get(key);
  if (cached) return cached;

  let count: TokenCounter;
  if (provider === 'openai') {
    try {
      const name = modelId.startsWith('gpt-6-')
        ? 'o200k_base'
        : getEncodingNameForModel(modelId as TiktokenModel);
      const encoding = getEncoding(name as TiktokenEncoding);
      count = (value) => encoding.encode(value, [], []).length;
    } catch {
      count = (value) => Buffer.byteLength(value, 'utf8');
    }
  } else {
    count = (value) => Buffer.byteLength(value, 'utf8');
  }

  counters.set(key, count);
  return count;
}

/** Estimate provider input with a safety margin; provider-reported usage remains authoritative. */
export function estimatePrompt(command: PromptInput, count: TokenCounter) {
  const messages = command.messages.map((message) => promptValue(message));
  const tools = command.tools ?? [];
  const serialized = JSON.stringify({ messages, tools });
  return (
    Math.ceil(count(serialized) * 1.15) +
    countAttachments(command.messages) +
    tools.length * 32 +
    64
  );
}

/** Split long summaries below the provider's input limit without discarding any source text. */
export function splitByTokenBudget(value: string, count: TokenCounter, limit: number) {
  if (!value) return ['No prior conversation content was available.'];
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(value.length, start + Math.max(1, limit * 3));
    while (end > start + 1 && count(value.slice(start, end)) > limit)
      end = start + Math.floor((end - start) * 0.7);
    if (end <= start) end = Math.min(value.length, start + 1);
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks;
}

/** Replace transport encodings and compaction-only metadata before counting or summarizing. */
export function promptValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(promptValue);
  if (!value || typeof value !== 'object') return value;
  const item = value as Record<string, unknown>;
  const type = item.type;
  if (type === 'image' || type === 'image-data')
    return { type: 'image', estimate: imageTokenEstimate };
  if (
    (type === 'file' || type === 'file-data') &&
    typeof item.mediaType === 'string' &&
    item.mediaType.startsWith('image/')
  ) {
    return { type: 'image', mediaType: item.mediaType, estimate: imageTokenEstimate };
  }
  return Object.fromEntries(
    Object.entries(item)
      .map(([key, child]) => [
        key,
        key === 'contextSequence' || key === 'contextKind'
          ? undefined
          : (key === 'data' || key === 'base64') && typeof child === 'string'
            ? `[binary data ${child.length} chars]`
            : promptValue(child),
      ])
      .filter(([, child]) => child !== undefined),
  );
}

function countAttachments(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((total, item) => total + countAttachments(item), 0);
  if (!value || typeof value !== 'object') return 0;
  const item = value as Record<string, unknown>;
  const image =
    item.type === 'image' ||
    item.type === 'image-data' ||
    ((item.type === 'file' || item.type === 'file-data') &&
      typeof item.mediaType === 'string' &&
      item.mediaType.startsWith('image/'));
  if (image) return imageTokenEstimate;
  if (item.type === 'file' || item.type === 'file-data') return fileTokenEstimate;
  return Object.values(item).reduce<number>((total, child) => total + countAttachments(child), 0);
}
