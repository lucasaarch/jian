import { Collapsible } from '@base-ui/react/collapsible';
import {
  BookOpen,
  CalendarClock,
  ChevronRight,
  FilePen,
  FileText,
  Globe,
  LoaderCircle,
  type LucideIcon,
  MousePointer2,
  MousePointerClick,
  PanelRight,
  Search,
  SquareTerminal,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTauri } from '../../hooks/useTauri';
import { took } from '../../lib/format';
import { languageOf } from '../../lib/highlight';
import type { ToolUse } from '../../lib/thread';
import {
  didInPage,
  didOnScreen,
  screenSubject,
  type ToolDetail,
  toolDetails,
  toolSubject,
  toolTitle,
} from '../../lib/toolCalls';
import { useShellStore } from '../../stores/shellStore';
import { CodeViewer, DiffViewer } from '../code/CodeViewer';

const icons: Record<string, LucideIcon> = {
  shell: SquareTerminal,
  run_script: SquareTerminal,
  process_output: SquareTerminal,
  read_file: FileText,
  list_directory: FileText,
  find_files: Search,
  search_files: Search,
  find_tools: Search,
  edit_file: FilePen,
  write_file: FilePen,
  apply_patch: FilePen,
  skill: BookOpen,
  browser_open: Globe,
  browser_read: Globe,
  browser_look: Globe,
  browser_act: MousePointerClick,
  computer: MousePointer2,
  browser_close: Globe,
  save_schedule: CalendarClock,
  list_schedules: CalendarClock,
  delete_schedule: CalendarClock,
};

/** Those whose page there is to be seen. */
const inPage = new Set(['browser_open', 'browser_read', 'browser_look', 'browser_act']);

/** What opens under a row, and closes back into it. */
export const unfolds =
  'h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-250 ease-[cubic-bezier(0.23,1,0.32,1)] data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0 motion-reduce:transition-none';

function Scrolls({ children }: { children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <pre tabIndex={0} className="max-h-72 overflow-auto px-4 py-3 text-xs leading-relaxed">
      {children}
    </pre>
  );
}

function Detail({ detail }: { detail: ToolDetail }) {
  return (
    <div className="grid min-w-0 grid-cols-1">
      {detail.title ? (
        <p className="truncate px-4 pt-3 text-xs text-muted">{detail.title}</p>
      ) : null}
      {detail.kind === 'text' ? (
        <CodeViewer
          text={detail.text}
          language={detail.language}
          numbers={false}
          wraps
          className="max-h-72 py-3"
        />
      ) : (
        <DiffViewer
          lines={detail.lines}
          language={languageOf(detail.title)}
          className="max-h-72 py-3"
        />
      )}
    </div>
  );
}

/** One use of a tool: a line of it, and under it what it was given and what came back. */
export function ToolCall({ use }: { use: ToolUse }) {
  const { name, input, outcome, result, ms } = use;
  const did =
    name === 'computer'
      ? didOnScreen(input)
      : name === 'browser_act' && outcome === 'done'
        ? didInPage(result ?? '')
        : null;
  const subject = name === 'computer' ? screenSubject(input) : did ? null : toolSubject(input);
  const details = toolDetails(name, input);
  const Icon = icons[name] ?? Wrench;
  const empty = details.length === 0 && !result;
  const { platform } = useTauri();

  return (
    <Collapsible.Root className="grid min-w-0 grid-cols-1">
      <div className="group/row flex min-w-0 items-center gap-1">
        <Collapsible.Trigger
          disabled={empty}
          className="group flex w-fit max-w-full min-w-0 items-center gap-2 -ml-2 rounded-full px-2 py-1 text-left text-[13px] text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-disabled:hover:text-muted"
        >
          {outcome === 'working' ? (
            <LoaderCircle
              size={14}
              aria-hidden="true"
              className="shrink-0 animate-spin motion-reduce:animate-none"
            />
          ) : outcome === 'failed' ? (
            <TriangleAlert size={14} aria-hidden="true" className="shrink-0 text-bad" />
          ) : (
            <Icon size={14} aria-hidden="true" className="shrink-0" />
          )}
          <span
            className={`${did ? 'min-w-0 truncate' : 'shrink-0'} first-letter:uppercase`}
            title={did ?? undefined}
          >
            {did ?? toolTitle(name)}
          </span>
          {subject ? <code className="min-w-0 truncate text-xs text-ink/80">{subject}</code> : null}
          {outcome === 'failed' ? <span className="sr-only">failed</span> : null}
          {ms === null ? null : (
            <span className="shrink-0 text-xs tabular-nums text-muted/75">{took(ms)}</span>
          )}
          {outcome === 'dropped' ? <span className="shrink-0 text-xs">not finished</span> : null}
          {empty ? null : (
            <ChevronRight
              size={13}
              aria-hidden="true"
              className="shrink-0 opacity-0 transition-[rotate,opacity] duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-panel-open:rotate-90 group-data-panel-open:opacity-100 motion-reduce:transition-none"
            />
          )}
        </Collapsible.Trigger>
        {inPage.has(name) && platform === 'macos' ? (
          <button
            type="button"
            aria-label="Show browser"
            title="Show browser"
            onClick={() => useShellStore.getState().set({ inspectorOpen: true })}
            className="grid size-6 shrink-0 place-items-center rounded-full text-muted opacity-0 transition hover:bg-glass-hover hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent group-hover/row:opacity-100"
          >
            <PanelRight size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <Collapsible.Panel className={unfolds}>
        <div className="mt-1.5 mb-2 grid min-w-0 grid-cols-1 divide-y divide-glass-edge overflow-hidden rounded-2xl border border-glass-edge bg-surface">
          {details.map((detail, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: what it was given never changes.
            <Detail key={at} detail={detail} />
          ))}
          {result ? (
            <Scrolls>
              <code
                className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${outcome === 'failed' ? 'text-bad' : 'text-muted'}`}
              >
                {result}
              </code>
            </Scrolls>
          ) : null}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
