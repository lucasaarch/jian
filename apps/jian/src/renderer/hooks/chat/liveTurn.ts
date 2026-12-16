import type { LlmStreamEvent } from '@jian/protocol';
import {
  appendToolEvent,
  currentTool,
  reconnectingStatus,
  reviewingResultsStatus,
  type ToolActivity,
  thinkingStatus,
  toolProgress,
  writingReplyStatus,
} from '../../lib/chat/activity';
import { type ConversationRow, turnRows } from '../../lib/chat/turnRows';

export interface LiveTurn {
  messages: ConversationRow[];
  answer: string;
  tools: readonly ToolActivity[];
  segmentId: string;
  reconnecting?: boolean;
  responding?: boolean;
  replay?: string;
}

export function liveTurnStatus(turn: LiveTurn) {
  if (turn.reconnecting) return reconnectingStatus;
  const current = currentTool(turn.tools);
  if (current) return toolProgress({ name: current.name, target: current.query ?? current.target });
  if (turn.responding && turn.answer.trim()) return writingReplyStatus;
  return turn.tools.some(({ result }) => result) ? reviewingResultsStatus : thinkingStatus;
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
    if (event.newSegment) {
      messages.push(
        ...turnRows({
          id: current.segmentId,
          text: current.answer,
          calls: current.tools,
          saved: true,
        }),
      );
    }
    messages.push({ id: event.id, role: 'user', text: event.text });
    return {
      ...current,
      messages,
      ...(event.newSegment
        ? { segmentId: event.id, answer: '', tools: [], responding: false, replay: undefined }
        : {}),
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
