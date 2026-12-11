import type { ToolActivity } from './activity';
import type { ConversationMessage } from './messages';

export type ConversationRow =
  | ConversationMessage
  | { id: string; role: 'activity'; calls: ToolActivity[]; live: boolean }
  | { id: string; role: 'duration'; seconds?: number; calls: readonly ToolActivity[] };

export function turnRows({
  id,
  text,
  calls,
  visible = text,
  live = false,
  writing = false,
  elapsed,
  saved = false,
}: {
  id: string;
  text: string;
  calls: readonly ToolActivity[];
  visible?: string;
  live?: boolean;
  writing?: boolean;
  elapsed?: number;
  saved?: boolean;
}): ConversationRow[] {
  const rows: ConversationRow[] = [];
  if (saved && (calls.length || (elapsed !== undefined && elapsed >= 1_000))) {
    rows.push({
      id: `${id}:duration`,
      role: 'duration',
      seconds: elapsed !== undefined ? Math.round(elapsed / 1_000) : undefined,
      calls,
    });
  }
  let offset = 0;
  const addText = (end: number) => {
    const part = visible.slice(offset, end);
    if (part.trim()) {
      rows.push({
        id: `${id}:text:${offset}`,
        role: 'assistant',
        text: part,
        writing,
        streaming: live || visible.length < text.length,
      });
    }
    offset = end;
  };
  for (const call of calls) {
    if (call.offset > visible.length) break;
    if (call.offset > offset) addText(call.offset);
    const previous = rows.at(-1);
    if (previous?.role === 'activity' && previous.calls[0]?.offset === call.offset) {
      previous.calls.push(call);
    } else {
      rows.push({ id: `${id}:tools:${call.id}`, role: 'activity', calls: [call], live });
    }
  }
  addText(visible.length);
  return rows;
}
