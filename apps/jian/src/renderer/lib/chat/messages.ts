import type { GetConversationResponse } from '@jian/protocol';
import { appendToolEvent, readToolEvent, type ToolActivity } from './activity';
import { type ConversationRow, turnRows } from './turnRows';

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  files?: string[];
  liveDelegated?: boolean;
  writing?: boolean;
  streaming?: boolean;
}

function messageBody(content: unknown): { text: string; files: string[] } {
  if (typeof content === 'string') return { text: content, files: [] };
  if (!Array.isArray(content)) return { text: '', files: [] };

  const text: string[] = [];
  const files: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') text.push(part.text);
    if (part.type === 'image' || part.type === 'file') {
      files.push(
        typeof part.filename === 'string'
          ? part.filename
          : part.type === 'image'
            ? 'Image'
            : 'File',
      );
    }
  }
  return { text: text.join('\n'), files };
}

export function historyRows(history: GetConversationResponse | undefined): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let id: string | undefined;
  let started: number | undefined;
  let ended: number | undefined;
  let text = '';
  let calls: ToolActivity[] = [];

  function finishResponse() {
    if (id) {
      rows.push(
        ...turnRows({
          id,
          text,
          calls,
          saved: true,
          elapsed: started !== undefined && ended !== undefined ? ended - started : undefined,
        }),
      );
    }
    id = undefined;
    ended = undefined;
    text = '';
    calls = [];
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
      const body = messageBody(message.content);
      if (body.text.trim() || body.files.length) {
        rows.push({
          id: message.id,
          role: 'user',
          ...body,
          ...(message.liveDelegated && { liveDelegated: true }),
        });
      }
      continue;
    }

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
