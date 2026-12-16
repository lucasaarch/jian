import type { LlmStreamEvent } from '@jian/protocol';

export const thinkingStatus = 'Thinking';

type ToolEvent = Extract<LlmStreamEvent, { type: 'tool-call' | 'tool-result' }>;

export interface ToolActivity {
  id: string;
  name: string;
  offset: number;
  query?: string;
  imagePrompt?: string;
  imageId?: string;
  audioId?: string;
  speechText?: string;
  fileId?: string;
  filename?: string;
  result?: { output: unknown; failed: boolean };
}

export interface ActivitySource {
  url: string;
  title: string;
}

function toolName(name: string, input: unknown): string {
  const id = record(input)?.id;
  if (name === 'call_memory_tool' && typeof id === 'string' && id.startsWith('memory.')) return id;
  if (name !== 'call_mcp_tool') return name.split('__').at(-1) || name;
  return (typeof id === 'string' ? id.split(':').at(-1) : undefined) || name;
}

function mediaId(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined;
}

export function appendToolEvent(
  activities: readonly ToolActivity[],
  event: ToolEvent,
  offset: number,
): ToolActivity[] {
  const { toolCallId: id, toolName: name } = event;
  const existing = activities.find((activity) => activity.id === id);
  if (event.type === 'tool-result') {
    const result = { output: event.output, failed: event.isError === true };
    const output = !result.failed ? record(result.output) : undefined;
    const shared = name === 'send_conversation_file';
    const attachment = {
      imageId: name === 'generate_image' || shared ? mediaId(output?.imageId) : undefined,
      audioId: name === 'generate_speech' || shared ? mediaId(output?.audioId) : undefined,
      fileId: shared ? mediaId(output?.fileId) : undefined,
      filename: shared && typeof output?.filename === 'string' ? output.filename : undefined,
      ...(shared && typeof output?.transcript === 'string' && { speechText: output.transcript }),
    };
    return existing
      ? activities.map((activity) =>
          activity === existing ? { ...activity, result, ...attachment } : activity,
        )
      : [...activities, { id, name: toolName(name, undefined), offset, result, ...attachment }];
  }
  if (existing) return [...activities];
  const args = record(event.input);
  const query = record(args?.arguments) ?? args;
  const search = query?.query ?? query?.q ?? query?.queries;
  const searchText = Array.isArray(search)
    ? search
        .slice(0, 5)
        .filter((value) => typeof value === 'string')
        .join(', ')
    : search;
  const label = toolName(name, event.input);
  return [
    ...activities,
    {
      id,
      name: label,
      offset,
      imagePrompt:
        name === 'generate_image' && typeof args?.prompt === 'string'
          ? args.prompt.trim().slice(0, 4_000) || undefined
          : undefined,
      speechText:
        name === 'generate_speech' && typeof args?.text === 'string'
          ? args.text.trim().slice(0, 4_000) || undefined
          : undefined,
      query:
        isWebSearch(label) && typeof searchText === 'string'
          ? searchText.trim().slice(0, 240)
          : undefined,
    },
  ];
}

export function readToolEvent(value: unknown): ToolEvent | undefined {
  const part = record(value);
  if (!part || typeof part.toolCallId !== 'string' || typeof part.toolName !== 'string') return;
  const { toolCallId, toolName } = part;
  if (part.type === 'tool-call')
    return { type: 'tool-call', toolCallId, toolName, input: part.input };
  if (part.type === 'tool-result') {
    return {
      type: 'tool-result',
      toolCallId,
      toolName,
      output: part.output,
      isError: part.isError === true,
    };
  }
}

export function isWebSearch(name: string): boolean {
  return /^(?:(?:\w+[-_])?web[-_]?search(?:[-_].*)?|(?:brave|tavily)[-_]search|search[-_]web)$/i.test(
    name,
  );
}

export function toolCaption(name: string): { active: string; complete: string } {
  if (isWebSearch(name)) return { active: 'Searching the web', complete: 'Searched the web' };
  switch (name) {
    case 'list_conversation_files':
      return { active: 'Finding attachments', complete: 'Found conversation files' };
    case 'read_conversation_file':
      return { active: 'Reading an attachment', complete: 'Read a conversation file' };
    case 'download_conversation_file':
      return { active: 'Downloading an attachment', complete: 'Downloaded a conversation file' };
    case 'send_conversation_file':
      return { active: 'Attaching a file', complete: 'Attached an existing file' };
    case 'generate_image':
      return { active: 'Generating an image', complete: 'Generated an image' };
    case 'generate_speech':
      return { active: 'Generating a voice reply', complete: 'Generated a voice reply' };
    case 'delegate_analysis':
      return { active: 'Running parallel analyses', complete: 'Ran parallel analyses' };
    case 'search_mcp_tools':
      return { active: 'Finding tools', complete: 'Looked up tools' };
    case 'run_mcp_program':
      return { active: 'Working with tools', complete: 'Ran a tool program' };
    case 'read_instructions':
      return { active: 'Reading agent instructions', complete: 'Read agent instructions' };
    case 'update_instructions':
      return { active: 'Updating agent instructions', complete: 'Updated agent instructions' };
    case 'search_memory_tools':
      return { active: 'Finding memory tools', complete: 'Found memory tools' };
    case 'call_memory_tool':
    case 'run_memory_program':
      return { active: 'Working with memories', complete: 'Used memory tools' };
    case 'read_memories':
    case 'get_memory':
    case 'memory.read_memories':
    case 'memory.get_memory':
      return { active: 'Reading memories', complete: 'Read memories' };
    case 'remember':
    case 'memory.remember':
      return { active: 'Saving a memory', complete: 'Saved a memory' };
    case 'forget_memory':
    case 'memory.forget_memory':
      return { active: 'Deleting a memory', complete: 'Deleted a memory' };
    case 'link_memories':
    case 'memory.link_memories':
      return { active: 'Linking memories', complete: 'Linked memories' };
    case 'unlink_memories':
    case 'memory.unlink_memories':
      return { active: 'Removing a memory link', complete: 'Removed a memory link' };
    case 'load_skill':
      return { active: 'Loading a skill', complete: 'Loaded a skill' };
    case 'search_skills':
      return { active: 'Finding skills', complete: 'Looked up skills' };
    default: {
      const label = /^[\w-]{1,80}$/.test(name) ? name.replace(/[_-]+/g, ' ') : 'a tool';
      return { active: `Using ${label}`, complete: `Used ${label}` };
    }
  }
}

export function generatedMediaError(call: ToolActivity): string | undefined {
  if (!call.result?.failed) return;
  const error = record(call.result.output)?.error;
  return typeof error === 'string' ? error.trim().slice(0, 1_000) || undefined : undefined;
}

export function activitySources(output: unknown): ActivitySource[] {
  const sources = new Map<string, ActivitySource>();
  function visit(value: unknown, depth: number) {
    if (depth > 6 || sources.size >= 30) return;
    if (typeof value === 'string' && value.length <= 100_000 && /^[\s]*[[{]/.test(value)) {
      try {
        visit(JSON.parse(value), depth + 1);
      } catch {
        // MCP text results can contain prose instead of JSON.
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 60)) visit(item, depth + 1);
      return;
    }
    const data = record(value);
    if (!data) return;
    const href = data.url ?? data.link ?? data.uri;
    const url = typeof href === 'string' && href.length <= 4096 ? URL.parse(href) : null;
    if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      const title = typeof data.title === 'string' ? data.title.trim().slice(0, 180) : '';
      sources.set(url.href, { url: url.href, title: title || url.hostname });
    }
    for (const key of [
      'results',
      'sources',
      'citations',
      'items',
      'structuredContent',
      'content',
      'data',
      'web',
    ]) {
      visit(data[key], depth + 1);
    }
    if (data.type === 'text') visit(data.text, depth + 1);
  }
  visit(output, 0);
  return [...sources.values()];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
