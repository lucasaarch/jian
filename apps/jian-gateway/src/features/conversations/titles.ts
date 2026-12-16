/** Conversation title rules shared by saved history and turn admission. */
export const NEW_THREAD_TITLE = 'New thread';
export const MAX_CONVERSATION_TITLE_LENGTH = 120;

const titleSourceLimit = 2_000;

export interface ConversationTitleSuggestionInput {
  tenantId: string;
  agentId: string;
  conversationId: string;
  provider: string;
  accountId: string;
  modelId: string;
  prompt: string;
}

export type ConversationTitleSuggester = (
  input: ConversationTitleSuggestionInput,
) => Promise<string>;

export class ConversationTitleUnavailableError extends Error {
  constructor() {
    super('This conversation needs a first message and a model to generate a title.');
    this.name = 'ConversationTitleUnavailableError';
  }
}

export class ConversationTitleGenerationError extends Error {
  constructor() {
    super('Could not generate a title with the connected provider.');
    this.name = 'ConversationTitleGenerationError';
  }
}

/** Create a short, safe fallback title from the first user text. */
export function initialConversationTitle(text: string): string {
  const firstLine = text.slice(0, 2_000).split(/\r?\n/, 1)[0]?.trim().replace(/\s+/g, ' ') ?? '';
  if (
    !firstLine ||
    /(?:bearer\s+|(?:password|secret|token|api[-_]?key)\s*[:=]|sk-[\w-]{12,})/i.test(firstLine)
  ) {
    return 'Conversation';
  }
  const characters = Array.from(firstLine);
  return characters.length > 64 ? `${characters.slice(0, 63).join('').trimEnd()}…` : firstLine;
}

/** Build the prompt shared by automatic and suggested titles without resending attachment bytes. */
export function conversationTitlePrompt(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, titleSourceLimit).trim();
  if (!Array.isArray(value)) return '';

  const text = value.flatMap((part: unknown) => {
    if (typeof part !== 'object' || part === null) return [];
    const item = part as { type?: unknown; text?: unknown };
    return item.type === 'text' && typeof item.text === 'string'
      ? [item.text.slice(0, titleSourceLimit)]
      : [];
  });
  const prompt = text.join('\n').slice(0, titleSourceLimit).trim();
  if (prompt) return prompt;

  const attachments = value.flatMap((part: unknown) => {
    if (typeof part !== 'object' || part === null) return [];
    const item = part as { type?: unknown; filename?: unknown; mediaType?: unknown };
    if (item.type !== 'image' && item.type !== 'file') return [];
    return [
      typeof item.filename === 'string' && item.filename
        ? item.filename.slice(0, 120)
        : typeof item.mediaType === 'string'
          ? item.mediaType
          : 'attachment',
    ];
  });
  return attachments.length
    ? `Attachments: ${attachments.join(', ')}`.slice(0, titleSourceLimit)
    : '';
}

export function cleanSuggestedTitle(candidate: string): string | undefined {
  if (typeof candidate !== 'string') return undefined;
  const firstLine = candidate.trim().split(/\r?\n/, 1)[0] ?? '';
  const title = firstLine.replace(/^["“”'‘’`*# ]+|["“”'‘’`* ]+$/g, '').trim();
  if (!title || title.toLowerCase() === NEW_THREAD_TITLE.toLowerCase()) return undefined;
  return Array.from(title).slice(0, MAX_CONVERSATION_TITLE_LENGTH).join('').trim() || undefined;
}
