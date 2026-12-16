/**
 * Assemble incremental voice transcripts in provider timestamp order. Keep the
 * full call bounded and track the latest caller utterance for tool delegation.
 */
import type { z } from 'zod';
import type { liveVoiceMessage } from './protocol.js';

export type LiveMessageContent = z.infer<typeof liveVoiceMessage>['content'];

export function liveMessageText(content: LiveMessageContent) {
  return typeof content === 'string'
    ? content
    : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

type Fragment = {
  role: 'user' | 'assistant';
  text: string;
  append?: boolean;
  atMs?: number;
  typed?: boolean;
};
const MAX_TRANSCRIPT_CHARS = 1_000_000;

export function createTranscript() {
  const fragments: Fragment[] = [];
  let size = 0;
  return {
    add(fragment: Fragment) {
      const text = fragment.text.replaceAll('\0', ' ').slice(0, MAX_TRANSCRIPT_CHARS - size);
      if (!text) return;
      size += text.length;
      fragments.push({ ...fragment, text });
    },
    currentCallerText() {
      const received: string[] = [];
      for (const part of [...fragments].reverse()) {
        if (part.typed) break;
        if (part.role === 'assistant') {
          if (received.length) break;
          continue;
        }
        received.unshift(part.text);
        if (!part.append || received.length >= 100) break;
      }
      return received.join('').trim().slice(-12_000);
    },
    text() {
      const ordered = fragments.some(({ atMs }) => atMs !== undefined)
        ? [...fragments].sort((a, b) => (a.atMs ?? Infinity) - (b.atMs ?? Infinity))
        : fragments;
      const lines: { role: Fragment['role']; text: string }[] = [];
      for (const fragment of ordered) {
        const previous = lines.at(-1);
        if (fragment.append && previous?.role === fragment.role) previous.text += fragment.text;
        else lines.push({ role: fragment.role, text: fragment.text });
      }
      return lines
        .filter(({ text }) => text.trim())
        .map(({ role, text }) => `${role === 'user' ? 'Caller' : 'Agent'}: ${text.trim()}`)
        .join('\n');
    },
  };
}
