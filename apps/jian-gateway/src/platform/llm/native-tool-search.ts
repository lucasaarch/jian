import { anthropic } from '@ai-sdk/anthropic';
import { openai } from '@ai-sdk/openai';
import { APICallError, type AssistantModelMessage, type ModelMessage, type ToolSet } from 'ai';
import type { ProviderKind } from '#gateway/core/providers/provider.js';

const anthropicSearchName = 'tool_search_tool_bm25';
const openAiSearchName = 'tool_search';

interface NativeToolSearch {
  provider: 'anthropic' | 'openai';
  name: string;
  tools: ToolSet;
}

export function nativeToolSearch(
  provider: ProviderKind,
  modelId: string,
): NativeToolSearch | undefined {
  if (
    provider === 'anthropic' &&
    /^claude-(?:(?:opus-4-[5-8]|sonnet-4-[56]|haiku-4-5)(?:-\d{8}|-latest)?|(?:opus|sonnet)-5(?:-5)?|haiku-5-5|(?:fable|mythos)-5(?:-[12])?)$/.test(
      modelId,
    )
  ) {
    return {
      provider,
      name: anthropicSearchName,
      tools: { [anthropicSearchName]: anthropic.tools.toolSearchBm25_20251119() },
    };
  }
  if (
    provider === 'openai' &&
    /^gpt-(?:5\.[4-6](?:-(?:mini|nano|pro|sol))?|6(?:\.[12])?-(?:astra|sol|terra|luna))(?:-\d{4}-\d{2}-\d{2})?$/.test(
      modelId,
    )
  ) {
    return {
      provider,
      name: openAiSearchName,
      tools: { [openAiSearchName]: openai.tools.toolSearch({ execution: 'server' }) },
    };
  }
  return undefined;
}

export function rejectedNativeToolSearch(error: unknown): boolean {
  return (
    APICallError.isInstance(error) &&
    error.statusCode === 400 &&
    /\b(?:tool_search|defer_loading)/i.test(error.message) &&
    /(?:not supported|unsupported|not available|not enabled|requires.*beta|unknown tool type|supported values)/i.test(
      error.message,
    )
  );
}

function clientCallIds(message: AssistantModelMessage): string[] {
  return typeof message.content === 'string'
    ? []
    : message.content.flatMap((part) =>
        part.type === 'tool-call' && !part.providerExecuted ? [part.toolCallId] : [],
      );
}

export class NativeToolSearchHistory {
  private readonly byClientCall = new Map<string, AssistantModelMessage>();

  constructor(private readonly searchName: string) {}

  remember(messages: readonly ModelMessage[]) {
    for (const message of messages) {
      if (message.role !== 'assistant' || typeof message.content === 'string') continue;
      const anchor = clientCallIds(message)[0];
      if (!anchor) continue;

      // The SDK can reproduce successful search references. Omit failed or incomplete pairs
      // together so a replay does not contain an unmatched provider-executed call.
      const completed = new Set(
        message.content.flatMap((part) =>
          part.type === 'tool-result' &&
          part.toolName === this.searchName &&
          part.output.type === 'json'
            ? [part.toolCallId]
            : [],
        ),
      );
      this.byClientCall.set(anchor, {
        ...message,
        content: message.content.filter(
          (part) =>
            !(
              (part.type === 'tool-call' || part.type === 'tool-result') &&
              part.toolName === this.searchName
            ) || completed.has(part.toolCallId),
        ),
      });
    }
  }

  replay(message: ModelMessage): ModelMessage {
    if (message.role !== 'assistant') return message;
    const ids = clientCallIds(message);
    const anchor = ids[0];
    const original = anchor && this.byClientCall.get(anchor);
    if (!original) return message;
    const originalIds = clientCallIds(original);
    return ids.length === originalIds.length && originalIds.every((id, i) => ids[i] === id)
      ? original
      : message;
  }
}
