import type { GetConversationResponse } from '@jian/protocol';

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part: unknown) => {
      if (
        part &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string'
      )
        return [part.text];
      return [];
    })
    .join('\n');
}

export function textMessages(history: GetConversationResponse | undefined): ConversationMessage[] {
  return (history ?? []).flatMap(({ id, role, content }) => {
    if (role !== 'user' && role !== 'assistant') return [];
    const text = messageText(content);
    return text.trim() ? [{ id, role, text }] : [];
  });
}
