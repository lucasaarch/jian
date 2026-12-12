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

  // A turn's activity stays at the first call in both the stream and the saved transcript.
  const anchor = calls[0]?.offset ?? 0;
  if (anchor <= visible.length) {
    if (anchor > 0) addText(anchor);
    if (saved && calls.length > 0) {
      rows.push({
        id: `${id}:work`,
        role: 'duration',
        seconds: elapsed !== undefined ? Math.round(elapsed / 1_000) : undefined,
        calls,
      });
    } else if (!saved && (calls.length || status)) {
      rows.push({ id: `${id}:work`, role: 'activity', calls, live, status });
    }
  }

  const shownMedia = new Set<string>();
  for (const call of calls) {
    if (call.offset > visible.length) break;
    const mediaId = call.imageId ?? call.audioId;
    if (mediaId && shownMedia.has(mediaId)) continue;
    if (call.offset > offset) addText(call.offset);
    if (mediaId) shownMedia.add(mediaId);
    if (call.imageId) {
      rows.push({ id: `${id}:image:${call.id}`, role: 'image', imageId: call.imageId });
    } else if (call.audioId) {
      rows.push({
        id: `${id}:audio:${call.id}`,
        role: 'audio',
        audioId: call.audioId,
        speechText: call.speechText,
      });
    }
  }
  addText(visible.length);
  return rows;
}
