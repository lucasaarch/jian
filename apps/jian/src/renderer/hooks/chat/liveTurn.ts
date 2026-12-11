import type { LlmStreamEvent } from '@jian/protocol';
import type { ConversationMessage } from '../../lib/chat/messages';

export interface LiveTurn {
  messages: ConversationMessage[];
  answer: string;
  delegationCalls: ReadonlySet<string>;
}

export function updateLiveTurn(current: LiveTurn, event: LlmStreamEvent): LiveTurn {
  if (event.type === 'conversation') {
    // Each accepted attempt sends this before replaying the answer from its saved state.
    return { ...current, answer: '', delegationCalls: new Set() };
  }
  if (event.type === 'text-delta') return { ...current, answer: current.answer + event.text };
  if (
    (event.type === 'tool-call' || event.type === 'tool-result') &&
    event.toolName === 'delegate_analysis'
  ) {
    const delegationCalls = new Set(current.delegationCalls);
    if (event.type === 'tool-call') delegationCalls.add(event.toolCallId);
    else delegationCalls.delete(event.toolCallId);
    return { ...current, delegationCalls };
  }
  return current;
}
