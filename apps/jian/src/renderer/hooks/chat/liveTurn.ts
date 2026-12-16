import type { LlmStreamEvent } from '@jian/protocol';
import { appendToolEvent, type ToolActivity } from '../../lib/chat/activity';
import type { ConversationRow } from '../../lib/chat/turnRows';

export interface LiveTurn {
  messages: ConversationRow[];
  answer: string;
  tools: readonly ToolActivity[];
  reconnecting?: boolean;
  responding?: boolean;
  replay?: string;
}

export function updateLiveTurn(current: LiveTurn, event: LlmStreamEvent): LiveTurn {
  if (event.type === 'conversation') {
    if (!current.reconnecting) return current;
    return { ...current, reconnecting: false, responding: false, replay: '', tools: [] };
  }
  // Cursor-based replay resumes after the last consumed event, without another conversation frame.
  if (current.reconnecting) current = { ...current, reconnecting: false };

  if (event.type === 'text-delta') {
    if (current.replay === undefined)
      return { ...current, responding: true, answer: current.answer + event.text };
    const replay = current.replay + event.text;
    // Keep already visible text while the gateway replays the same prefix.
    return current.answer.startsWith(replay) && current.answer !== replay
      ? { ...current, replay }
      : { ...current, responding: true, answer: replay, replay: undefined };
  }
  if (event.type === 'steering') {
    if (current.messages.some(({ id }) => id === event.id)) return current;
    const messages = [...current.messages];
    if (event.newSegment && current.answer) {
      messages.push({ id: `${event.id}:previous-answer`, role: 'assistant', text: current.answer });
    }
    messages.push({ id: event.id, role: 'user', text: event.text });
    return {
      ...current,
      messages,
      ...(event.newSegment ? { answer: '', responding: false, replay: undefined } : {}),
    };
  }
  if (event.type === 'tool-call' || event.type === 'tool-result') {
    const tools = appendToolEvent(current.tools, event, (current.replay ?? current.answer).length);
    return { ...current, tools, responding: false };
  }
  if (event.type === 'finish' && current.replay !== undefined)
    return { ...current, answer: current.replay, replay: undefined };
  return current;
}
