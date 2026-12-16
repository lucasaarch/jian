import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import type { ChatContentPart } from '#gateway/core/llm/ports.js';

export type LiveMessageContent =
  | string
  | Extract<ChatContentPart, { type: 'text' | 'image' | 'file' }>[];

export function liveMessageText(content: LiveMessageContent) {
  return typeof content === 'string'
    ? content
    : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

export interface LiveCallHistory {
  open(tenantId: string, agentId: string): Promise<string>;
  saveMessage(
    scope: ConversationScope,
    id: string,
    content: LiveMessageContent,
    delegated: boolean,
  ): Promise<boolean>;
  save(
    scope: ConversationScope,
    transcript: string,
    durationMs: number,
  ): Promise<string | undefined>;
  saveSummary(scope: ConversationScope, callId: string, summary: string | null): Promise<void>;
}

type Fragment = { role: 'user' | 'assistant'; text: string; append?: boolean; atMs?: number };
const MAX_TRANSCRIPT_CHARS = 1_000_000;

export class LiveTranscript {
  private readonly fragments: Fragment[] = [];
  private size = 0;

  add(fragment: Fragment) {
    const text = fragment.text.slice(0, MAX_TRANSCRIPT_CHARS - this.size);
    if (!text) return;
    this.size += text.length;
    this.fragments.push({ ...fragment, text });
  }

  text() {
    const fragments = this.fragments.some(({ atMs }) => atMs !== undefined)
      ? [...this.fragments].sort((a, b) => (a.atMs ?? Infinity) - (b.atMs ?? Infinity))
      : this.fragments;
    const lines: { role: Fragment['role']; text: string }[] = [];
    for (const fragment of fragments) {
      const last = lines.at(-1);
      if (fragment.append && last?.role === fragment.role) last.text += fragment.text;
      else lines.push({ role: fragment.role, text: fragment.text });
    }
    return lines
      .filter(({ text }) => text.trim())
      .map(({ role, text }) => `${role === 'user' ? 'Caller' : 'Agent'}: ${text.trim()}`)
      .join('\n');
  }
}
