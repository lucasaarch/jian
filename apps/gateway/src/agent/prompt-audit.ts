import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { promptText, tokenCounter } from '../context/budget.js';
import { TURN_CONTEXT } from '../context/markers.js';

function digest(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(value) ?? '')
    .digest('hex')
    .slice(0, 24);
}

type Fingerprint = { instructions: string; tools: string; items: string[] };
const previous = new Map<string, Fingerprint>();

/** Compare the actual Codex body after SDK conversion. A matching input is a candidate
 * for reuse, not evidence of a provider hit. Keep only bounded digests, never message text. */
export function observeCodex(fetcher: typeof fetch) {
  let report: Record<string, unknown> | undefined;
  const send: typeof fetch = async (input, init) => {
    const response = await fetcher(input, init);
    if (response.ok && typeof init?.body === 'string') {
      try {
        const body = JSON.parse(init.body);
        const key = body.prompt_cache_key;
        if (typeof key === 'string' && Array.isArray(body.input)) {
          const current: Fingerprint = {
            instructions: digest(body.instructions),
            tools: digest(body.tools),
            items: body.input.slice(0, 2048).map(digest),
          };
          const before = previous.get(key);
          const divergence = !before
            ? 'cold'
            : before.tools !== current.tools
              ? 'tools'
              : before.instructions !== current.instructions
                ? 'instructions'
                : undefined;
          let shared = 0;
          if (before && !divergence) {
            while (shared < current.items.length && current.items[shared] === before.items[shared])
              shared++;
          }
          report = {
            // Persist only presence, never the opaque routing value.
            turnStateSent: new Headers(init.headers).has('x-codex-turn-state'),
            turnStateReceived: response.headers.has('x-codex-turn-state'),
            instructions: current.instructions,
            tools: current.tools,
            input: digest(current.items),
            sharedItems: shared,
            sharedBytes: shared
              ? Buffer.byteLength(JSON.stringify(body.input.slice(0, shared)))
              : 0,
            comparedItems: current.items.length,
            divergence: divergence ?? (shared === before?.items.length ? 'append' : 'input'),
          };
          previous.delete(key);
          previous.set(key, current);
          if (previous.size > 64) previous.delete(previous.keys().next().value as string);
        }
      } catch {
        /* Diagnostics must never cause a successful request to be retried. */
      }
    }
    return response;
  };
  return {
    send,
    take() {
      const result = report;
      report = undefined;
      return result;
    },
  };
}

/** Estimates in the same unscaled units as prompt.breakdown. These subcategories
 * describe leading contributors; provider billing is recorded separately in usage. */
export function measureParts(
  model: { provider: string; modelId: string },
  messages: ModelMessage[],
  pinned: string | undefined,
) {
  const count = tokenCounter(model.provider, model.modelId);
  const parts = {
    skills: pinned ? count(pinned) : 0,
    automaticMemory: 0,
    memoryTools: 0,
    historyTools: 0,
    activeTools: 0,
    conversation: 0,
    documents: 0,
    visualPages: 0,
  };
  for (const message of messages) {
    if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        const size = count(promptText(part, () => parts.visualPages++));
        if (['read_memories', 'explore_memory', 'memory_history'].includes(part.toolName))
          parts.memoryTools += size;
        else if (part.toolName === 'load_skill') parts.skills += size;
        else if (part.toolName === 'analyze_media') parts.documents += size;
        else parts.activeTools += size;
      }
    } else if (typeof message.content === 'string') {
      const text = message.content;
      if (message.role === 'assistant' && text.startsWith('Recorded tool activity from run '))
        parts.historyTools += count(text);
      else if (message.role === 'user' && text.startsWith(TURN_CONTEXT)) {
        const memory = text
          .split('\n\n')
          .find((section) => section.startsWith('Relevant shared memories: '));
        if (memory) parts.automaticMemory += count(memory);
        const skills = text.split('Workspace skills for this turn:\n')[1];
        if (skills)
          parts.skills += count(
            skills.split(
              /\n\n(?=Session objective|Your conversations|Context:|Current activities)/,
            )[0] ?? '',
          );
      } else parts.conversation += count(text);
    } else if (message.role === 'user') {
      for (const [index, part] of message.content.entries()) {
        if (part.type === 'text')
          parts[index === 0 ? 'conversation' : 'documents'] += count(part.text);
        else parts.visualPages++;
      }
    } else parts.activeTools += count(promptText(message));
  }
  return parts;
}
