import { languageOf } from './highlight';
import { toolLabel } from './thread';

export type DiffLine = { sign: '+' | '-' | ' '; text: string };
/** A piece of what a tool was given, as a person reads it. */
export type ToolDetail =
  | { kind: 'text'; title: string | null; text: string; language: string }
  | { kind: 'diff'; title: string | null; lines: DiffLine[] };

type Input = Record<string, unknown>;

const isRecord = (value: unknown): value is Input =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

function read(input: string): Input {
  try {
    const value: unknown = JSON.parse(input);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** What is done by a tool of Jian's own, said as something that was done. */
const done: Record<string, string> = {
  shell: 'Ran',
  run_script: 'Ran a script',
  read_file: 'Read',
  list_directory: 'Listed',
  find_files: 'Looked for files',
  search_files: 'Searched',
  edit_file: 'Edited',
  write_file: 'Wrote',
  apply_patch: 'Changed files',
  process_output: 'Read what it printed',
  stop_process: 'Stopped',
  remember: 'Remembered',
  recall: 'Recalled',
  forget: 'Forgot',
  skill: 'Read a skill',
  use_tools: 'Ran a plan',
  find_tools: 'Looked for tools',
  browser_open: 'Opened',
  browser_read: 'Read the page',
  browser_look: 'Looked at the page',
  browser_act: 'Used the page',
  browser_close: 'Closed the page',
  use_machine: 'Moved to',
  save_schedule: 'Scheduled',
  list_schedules: 'Looked at the schedules',
  delete_schedule: 'Deleted a schedule',
  summarize: 'Asked for a summary',
};

/** What an agent did on the screen, by what it was asked to do. */
const onScreen: Record<string, string> = {
  screenshot: 'Looked at the screen',
  left_click: 'Clicked',
  right_click: 'Right-clicked',
  double_click: 'Double-clicked',
  mouse_move: 'Moved the pointer',
  type: 'Typed',
  key: 'Pressed',
  scroll: 'Scrolled',
  left_click_drag: 'Dragged',
  wait: 'Waited',
  end_session: 'Left the screen',
};

export function didOnScreen(input: string): string {
  const { action } = read(input);
  return onScreen[text(action) ?? ''] ?? 'Used the computer';
}

/** What it typed or pressed there. */
export function screenSubject(input: string): string | null {
  const given = read(input);
  return text(given.text)?.split('\n')[0] ?? text(given.key) ?? null;
}

/** What an agent did in a page, as the first line of what came back says it. */
export function didInPage(result: string): string | null {
  const [did] = /^(Pressed|Wrote in|Chose|Scrolled|Went) ?.*(?=\.$)/m.exec(result) ?? [];
  return did ?? null;
}

export const toolTitle = (name: string) => done[name] ?? toolLabel(name);

/** What it was about, in one line: a command, a file, what was looked for. */
export function toolSubject(input: string): string | null {
  const given = read(input);
  const [file] = records(given.files);
  const [path] = Array.isArray(given.paths) ? given.paths : [];
  const said =
    text(given.command) ??
    text(given.path) ??
    text(given.machine) ??
    text(path) ??
    text(file?.path) ??
    text(given.pattern) ??
    text(given.query) ??
    text(given.url) ??
    text(given.key) ??
    text(given.name) ??
    text(given.title);
  return said?.trim().split('\n')[0] ?? null;
}

const replaced = ({ old, new: next }: Input): DiffLine[] => [
  ...(text(old)?.split('\n') ?? []).map((line): DiffLine => ({ sign: '-', text: line })),
  ...(text(next)?.split('\n') ?? []).map((line): DiffLine => ({ sign: '+', text: line })),
];

const patched = (patch: string): DiffLine[] =>
  patch.split('\n').map((line) => {
    const sign = line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ';
    return { sign, text: sign === ' ' ? line.replace(/^ /, '') : line.slice(1) };
  });

/** All it was given. A tool this panel does not know shows it as it was written. */
export function toolDetails(name: string, input: string): ToolDetail[] {
  const given = read(input);
  const patch = text(given.patch);
  if (name === 'apply_patch' && patch)
    return [{ kind: 'diff', title: null, lines: patched(patch) }];
  if (name === 'edit_file') {
    const files = [...records(given.files), given].filter(({ path }) => text(path));
    const details = files.flatMap((file): ToolDetail[] => {
      const lines = [...records(file.replacements), file].flatMap(replaced);
      return lines.length > 0 ? [{ kind: 'diff', title: text(file.path), lines }] : [];
    });
    if (details.length > 0) return details;
  }
  const content = text(given.content);
  if (name === 'write_file' && content)
    return [
      {
        kind: 'text',
        title: text(given.path),
        text: content,
        language: languageOf(text(given.path)),
      },
    ];
  const command = text(given.command) ?? text(given.script);
  if (command) {
    const language = text(given.command) ? 'bash' : (text(given.language) ?? 'javascript');
    return [{ kind: 'text', title: null, text: command, language }];
  }
  return Object.keys(given).length > 0
    ? [{ kind: 'text', title: null, text: JSON.stringify(given, null, 2), language: 'json' }]
    : [];
}
