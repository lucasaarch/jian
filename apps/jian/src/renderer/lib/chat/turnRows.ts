import type { ToolActivity } from './activity';
import type { ConversationMessage } from './messages';

export type ConversationImage = { id: string; role: 'image' } & (
  | { imageId: string }
  | { status: 'generating' | 'failed' | 'interrupted' | 'unavailable' }
);

export type ConversationRow =
  | ConversationMessage
  | ConversationImage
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
  const shownImages = new Set<string>();
  for (const call of calls) {
    if (call.offset > visible.length) break;
    if (call.imageId && shownImages.has(call.imageId)) continue;
    if (call.offset > offset) addText(call.offset);
    // Recorded tools have one place in the report. Media still belongs in the transcript.
    if (saved && !call.imageId) continue;
    if (call.name === 'generate_image') {
      const rowId = `${id}:image:${call.id}`;
      if (call.imageId) {
        shownImages.add(call.imageId);
        rows.push({ id: rowId, role: 'image', imageId: call.imageId });
      } else {
        const status = call.result
          ? call.result.failed
            ? 'failed'
            : 'unavailable'
          : live
            ? 'generating'
            : 'interrupted';
        rows.push({ id: rowId, role: 'image', status });
      }
      continue;
    }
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
