import type { GetConversationResponse } from '@jian/protocol';
import type { ToolActivity } from './activity';
import type { ConversationMessage } from './messages';

export type ConversationImage = { id: string; role: 'image'; imageId: string };
export type ConversationAudio = { id: string; role: 'audio'; audioId: string; speechText?: string };
export type ConversationCall = {
  id: string;
  role: 'live-call';
} & NonNullable<GetConversationResponse[number]['liveCall']>;

export type ConversationRow =
  | ConversationMessage
  | { id: string; role: 'file'; fileId: string; filename: string }
  | ConversationImage
  | ConversationAudio
  | ConversationCall
  | { id: string; role: 'activity'; calls: readonly ToolActivity[]; live: boolean; status?: string }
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
  status,
}: {
  id: string;
  text: string;
  calls: readonly ToolActivity[];
  visible?: string;
  live?: boolean;
  writing?: boolean;
  elapsed?: number;
  saved?: boolean;
  status?: string;
}): ConversationRow[] {
  const rows: ConversationRow[] = [];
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

  // Group consecutive tools until the agent speaks again or produces visible media.
  // The saved timestamps measure the entire turn, never each individual block.
  const shownMedia = new Set<string>();
  let start = 0;
  function activity(end: number, finished: boolean) {
    const group = calls.slice(start, end);
    const anchor = group[0]?.offset ?? offset;
    if (anchor > visible.length) return;
    if (anchor > offset) addText(anchor);
    const key = `${id}:work:${start}`;
    if (finished && group.length) {
      const seconds =
        !start && end === calls.length && elapsed !== undefined
          ? Math.round(elapsed / 1_000)
          : undefined;
      rows.push({ id: key, role: 'duration', seconds, calls: group });
    } else if (group.length || status) {
      rows.push({ id: key, role: 'activity', calls: group, live, status });
    }
    start = end;
  }

  let visibleCalls = 0;
  for (const [index, call] of calls.entries()) {
    if (call.offset > visible.length) break;
    visibleCalls = index + 1;
    const previous = calls[index - 1];
    if (index > start && previous && visible.slice(previous.offset, call.offset).trim()) {
      activity(index, true);
    }
    const mediaId = call.imageId ?? call.audioId ?? call.fileId;
    if (!mediaId || shownMedia.has(mediaId)) continue;
    shownMedia.add(mediaId);
    activity(index + 1, true);
    if (call.offset > offset) addText(call.offset);
    if (call.imageId) {
      rows.push({ id: `${id}:image:${call.id}`, role: 'image', imageId: call.imageId });
    } else if (call.audioId) {
      rows.push({
        id: `${id}:audio:${call.id}`,
        role: 'audio',
        audioId: call.audioId,
        speechText: call.speechText,
      });
    } else if (call.fileId) {
      rows.push({
        id: `${id}:file:${call.id}`,
        role: 'file',
        fileId: call.fileId,
        filename: call.filename || 'File',
      });
    }
  }
  const lastCall = calls[visibleCalls - 1];
  const hasTextAfterTools = lastCall && Boolean(visible.slice(lastCall.offset).trim());
  const hasOpenActivity = start < visibleCalls && !saved && !hasTextAfterTools;
  if (start < visibleCalls) activity(visibleCalls, !hasOpenActivity);
  addText(visible.length);
  if (!saved && !hasOpenActivity && status) activity(visibleCalls, false);
  return rows;
}
