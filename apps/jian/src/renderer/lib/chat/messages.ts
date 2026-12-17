import type { GetConversationResponse } from '@jian/protocol';
import { appendToolEvent, readToolEvent, type ToolActivity } from './activity';
import { isAudioType } from './attachments';
import { type ConversationRow, turnRows } from './turnRows';

type ReceivedAudio = NonNullable<GetConversationResponse[number]['receivedAudio']>;
export type UserAudio =
  | ReceivedAudio
  | { data: string; mediaType: string; transcript?: string }
  | { transcript: string };

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  files?: ReceivedFile[];
  audio?: UserAudio[];
  images?: { src: string; name: string }[];
  liveDelegated?: boolean;
  writing?: boolean;
  streaming?: boolean;
}

export interface ReceivedFile {
  attachmentId?: string;
  data?: string;
  filename: string;
  mediaType?: string;
}

// Older turns can contain a transcript without the original recording.
function audioTranscript(data: string) {
  const header = 'Audio transcript\n\n';
  if (!data.startsWith(btoa(header))) return;
  try {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes).slice(header.length);
  } catch {
    return;
  }
}

export function messageBody(content: unknown, recording?: ReceivedAudio) {
  const audio: UserAudio[] = recording ? [recording] : [];
  const images: NonNullable<ConversationMessage['images']> = [];
  if (!Array.isArray(content))
    return { text: typeof content === 'string' ? content : '', files: [], audio, images };

  const text: string[] = [];
  const files: ReceivedFile[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') text.push(part.text);
    if (part.type === 'file') {
      // A channel message has one attachment. Its model-facing file is the transcript.
      if (recording) continue;
      if (typeof part.data === 'string') {
        if (isAudioType(part.mediaType)) {
          audio.push({
            data: part.data,
            mediaType: part.mediaType,
            ...(typeof part.transcript === 'string' ? { transcript: part.transcript } : {}),
          });
          continue;
        }
        const transcript = part.mediaType === 'text/plain' && audioTranscript(part.data);
        if (transcript) {
          audio.push({ transcript });
          continue;
        }
      }
    }
    if (
      (part.type === 'image' || part.type === 'file') &&
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(part.mediaType) &&
      typeof part.data === 'string' &&
      part.data
    ) {
      images.push({
        src: `data:${part.mediaType};base64,${part.data}`,
        name: typeof part.filename === 'string' && part.filename ? part.filename : 'Attached image',
      });
      continue;
    }
    if (part.type === 'image' || part.type === 'file') {
      if (part.type === 'file') {
        files.push({
          filename: typeof part.filename === 'string' ? part.filename : 'File',
          ...(typeof part.attachmentId === 'string' ? { attachmentId: part.attachmentId } : {}),
          ...(typeof part.data === 'string' ? { data: part.data } : {}),
          ...(typeof part.mediaType === 'string' ? { mediaType: part.mediaType } : {}),
        });
      } else {
        files.push({ filename: typeof part.filename === 'string' ? part.filename : 'Image' });
      }
    }
  }
  return { text: text.join('\n'), files, audio, images };
}

export function historyRows(history: GetConversationResponse | undefined): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let id: string | undefined;
  let started: number | undefined;
  let ended: number | undefined;
  let text = '';
  let calls: ToolActivity[] = [];
  let live = false;

  function finishResponse() {
    if (id) {
      rows.push(
        ...turnRows({
          id,
          text,
          calls,
          saved: !live,
          live,
          elapsed: started !== undefined && ended !== undefined ? ended - started : undefined,
        }),
      );
    }
    id = undefined;
    ended = undefined;
    text = '';
    calls = [];
    live = false;
  }

  for (const message of history ?? []) {
    if (message.liveCall) {
      finishResponse();
      started = undefined;
      rows.push({ id: message.id, role: 'live-call', ...message.liveCall });
      continue;
    }
    if (message.role === 'system') continue;
    const time = Date.parse(message.createdAt);
    if (message.role === 'user') {
      finishResponse();
      started = time;
      const body = messageBody(message.content, message.receivedAudio);
      if (body.text.trim() || body.files.length || body.audio.length || body.images.length) {
        rows.push({
          id: message.id,
          role: 'user',
          ...body,
          ...(message.liveDelegated && { liveDelegated: true }),
        });
      }
      continue;
    }

    if (message.inProgress) live = true;
    id ??= message.id;
    ended = time;
    const parts: unknown[] =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : Array.isArray(message.content)
          ? message.content
          : [];
    let needsBreak = Boolean(text) && message.role === 'assistant';
    for (const part of parts) {
      const tool = readToolEvent(part);
      if (tool) {
        calls = appendToolEvent(calls, tool, text.length);
      } else if (
        part &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string' &&
        part.text
      ) {
        if (needsBreak && calls.at(-1)?.offset !== text.length) text += '\n\n';
        text += part.text;
        needsBreak = false;
      }
    }
  }
  finishResponse();
  return rows;
}
