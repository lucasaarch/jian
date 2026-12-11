import type { GetConversationResponse } from '@jian/protocol';

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  files?: string[];
  writing?: boolean;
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

export function textMessages(history: GetConversationResponse | undefined): ConversationMessage[] {
  return (history ?? []).flatMap(({ id, role, content }) => {
    if (role !== 'user' && role !== 'assistant') return [];
    const { text, files } = messageBody(content);
    return text.trim() || files.length ? [{ id, role, text, files }] : [];
  });
}
