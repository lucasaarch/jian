import type { Run, ToolStep } from '../../lib/api';
import { toolLabel } from './tool-labels';

type ActivitySource = { url: string; title: string };

export function isWebSearch(name: string): boolean {
  return /^(?:(?:\w+[-_])?web[-_]?search(?:[-_].*)?|(?:brave|tavily)[-_]search|search[-_]web)$/i.test(
    name,
  );
}

export function toolCaption(name: string): { active: string; complete: string } {
  if (isWebSearch(name)) return { active: 'Searching the web', complete: 'Searched the web' };
  switch (name) {
    case 'browser_open':
      return { active: 'Opening the browser', complete: 'Opened the browser' };
    case 'fetch_url':
    case 'browser_snapshot':
      return { active: 'Reading the page', complete: 'Read the page' };
    case 'browser_control':
    case 'browser_act':
    case 'browser_actions':
      return { active: 'Interacting with the page', complete: 'Interacted with the page' };
    case 'load_tools':
    case 'load_mcp_tools':
      return { active: 'Loading tools', complete: 'Loaded tools' };
    case 'read_run_checkpoints':
      return { active: 'Reviewing previous steps', complete: 'Reviewed previous steps' };
    case 'ask_agent':
      return { active: 'Asking another agent', complete: 'Asked another agent' };
    case 'spawn_subagent':
      return { active: 'Delegating work', complete: 'Delegated work' };
    case 'ask_user':
      return { active: 'Asking for your input', complete: 'Asked for your input' };
    case 'run_command':
      return { active: 'Running a command', complete: 'Ran a command' };
    case 'read_artifact':
      return { active: 'Reading a large result', complete: 'Read a large result' };
    case 'react_to_message':
      return { active: 'Reacting to a message', complete: 'Reacted to a message' };
    case 'search_files':
      return { active: 'Searching files', complete: 'Searched files' };
    case 'find_files':
      return { active: 'Finding files', complete: 'Found files' };
    case 'list_directory':
      return { active: 'Checking a folder', complete: 'Checked a folder' };
    case 'read_file':
      return { active: 'Reading files', complete: 'Read files' };
    case 'write_file':
      return { active: 'Writing a file', complete: 'Wrote a file' };
    case 'edit_file':
      return { active: 'Editing files', complete: 'Edited files' };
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

export function toolSubject(name: string, input?: string, truncated = false): string | undefined {
  if (!input) return;
  let args: Record<string, unknown> | undefined;
  try {
    const data = record(JSON.parse(input));
    args = record(data?.arguments) ?? data;
  } catch {
    // A brief timeline often cuts an edit inside its replacement text. Only use a
    // complete leading path field, never a path-like fragment in the file contents.
    if (!truncated || !['edit_file', 'write_file', 'read_file'].includes(name)) return;
    const path = /^\s*\{\s*"path"\s*:\s*("(?:[^"\\]|\\.)*")\s*,/.exec(input)?.[1];
    if (!path) return;
    try {
      args = { path: JSON.parse(path) };
    } catch {
      return;
    }
  }

  let value: unknown;
  if (isWebSearch(name)) {
    const query = args?.query ?? args?.q ?? args?.queries;
    value = Array.isArray(query)
      ? query
          .slice(0, 5)
          .filter((part): part is string => typeof part === 'string')
          .join(', ')
      : query;
  } else if (name === 'load_skill') {
    value = args?.name;
  } else if (name === 'read_file' || name === 'edit_file' || name === 'write_file') {
    const paths = args?.paths;
    const files = args?.files;
    const path =
      args?.path ??
      (Array.isArray(paths) ? paths[0] : undefined) ??
      (Array.isArray(files) ? record(files[0])?.path : undefined);
    value = typeof path === 'string' ? path.split(/[\\/]/).at(-1) : undefined;
  } else if (['fetch_url', 'browser_open', 'browser_snapshot', 'inspect_page'].includes(name)) {
    const url = typeof args?.url === 'string' ? URL.parse(args.url) : null;
    value = url && ['https:', 'http:'].includes(url.protocol) ? url.hostname : undefined;
  }
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, 120) || undefined
    : undefined;
}

export function activityCaption(
  name: string,
  mcp: ToolStep['mcp'],
  subject: string | undefined,
  done = false,
): string {
  const tool = mcp?.tool ?? name;
  const caption = toolCaption(tool);
  const label = done
    ? caption.complete
    : caption.active.startsWith('Using ')
      ? toolLabel(name, mcp)
      : caption.active;
  if (!subject) return label;
  if (isWebSearch(tool)) return `${label} for “${subject}”`;
  if (['read_file', 'edit_file', 'write_file'].includes(tool)) {
    const verb = label.split(' ')[0];
    return `${verb} ${subject}`;
  }
  return `${label} · ${subject}`;
}

export function agentActivity(
  run: Pick<Run, 'status' | 'progress'>,
  steps: ToolStep[] = [],
): string {
  const { status, progress } = run;
  if (status === 'queued') return progress?.queued ? 'Waiting for a free slot' : 'Starting';
  if (status === 'waiting') return 'Waiting for input';
  if (progress?.reconnecting) return 'Reconnecting to the model';

  // The live stream can start writing before the last tool's completion reaches the timeline.
  if (progress?.phase === 'writing' && progress.text) return 'Writing a reply';
  const tool = progress?.phase === 'tool' ? progress.tool : undefined;
  const active = steps.findLast(
    (step) => step.status === 'running' && (!tool || step.toolName === tool),
  );
  const name = tool ?? active?.toolName;
  if (name) {
    const mcp = active?.mcp ?? progress?.mcp;
    return activityCaption(
      name,
      mcp,
      toolSubject(mcp?.tool ?? name, active?.input, active?.inputTruncated),
    );
  }
  if (progress?.text) return 'Writing a reply';
  if (steps.some((step) => step.status === 'done')) return 'Reviewing results';
  if (progress?.phase === 'tool') return 'Using a tool';
  return 'Thinking';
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
