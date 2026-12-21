import { AudioLines, ChevronRight, Globe, ImageIcon, Search, Wrench } from 'lucide-react';
import { type ReactNode, useContext, useId, useState } from 'react';
import {
  activitySources,
  currentTool,
  generatedMediaError,
  isWebSearch,
  reviewingResultsStatus,
  type ToolActivity,
  thinkingStatus,
  toolCaption,
  toolProgress,
} from '../../lib/chat/activity';
import { savedGitPatch } from '../../lib/chat/diff';
import { OpenDiffContext } from '../../lib/chat/diff-focus';
import type { ConversationRow } from '../../lib/chat/turnRows';
import { Button } from '../ui/Button';
import { Disclosure } from '../ui/Disclosure';
import { ShinyText } from '../ui/ShinyText';

const MAX_RESULT_LENGTH = 12_000;
const activityLine =
  '-ml-1 flex min-h-6 min-w-0 max-w-full items-center gap-2 rounded-control px-1 py-0.5 text-left leading-5';
const activityButton = `${activityLine} justify-self-start transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent`;
const chevron = 'shrink-0 motion-safe:transition-transform';

function sameTool(a: string, b: string) {
  return a === b || (isWebSearch(a) && isWebSearch(b));
}

function generatesMedia(name: string) {
  return name === 'generate_image' || name === 'generate_speech';
}

type DisclosureState = { open: boolean; toggle: () => void };
type ActivityRow = Extract<ConversationRow, { role: 'activity' | 'duration' }>;

export function ConversationTurnActivity({
  row,
  fallbackStatus,
}: {
  row: ActivityRow;
  fallbackStatus?: string;
}) {
  // A single result can acquire both a group and a summary as more calls arrive.
  // Keep choices on the turn so changing parents never loses an open result.
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const live = row.role === 'activity' && row.live;
  const status = row.role === 'activity' ? row.status : undefined;
  const pending = live ? currentTool(row.calls) : undefined;
  const groups: [ToolActivity, ...ToolActivity[]][] = [];
  for (const call of row.calls) {
    if (live && !call.result) continue;
    const last = groups.at(-1);
    if (last && !generatesMedia(call.name) && sameTool(last[0].name, call.name)) {
      last.push(call);
    } else groups.push([call]);
  }

  const progress =
    status ||
    (pending && toolProgress({ name: pending.name, target: pending.query ?? pending.target })) ||
    (fallbackStatus !== thinkingStatus ? fallbackStatus : undefined) ||
    (live ? (groups.length ? reviewingResultsStatus : thinkingStatus) : fallbackStatus);
  const summaryProgress =
    progress === reviewingResultsStatus ? reviewingResultsLabel(groups) : progress;
  const showSummary = row.role === 'duration' || groups.length > 1 || Boolean(progress);
  function disclosure(key: string, initiallyOpen = false, parent?: string): DisclosureState {
    const open = expanded.get(key) ?? initiallyOpen;
    return {
      open,
      toggle: () =>
        setExpanded((previous) => {
          const next = new Map(previous);
          // Closing the last expanded detail should leave its visible parents open.
          if (showSummary) next.set('summary', true);
          if (parent) next.set(parent, true);
          return next.set(key, !open);
        }),
    };
  }

  const activity = groups.length ? (
    <div className="grid min-w-0 justify-items-start gap-1.5 text-[13px] text-muted">
      {groups.map((calls) => {
        const first = calls[0];
        const key = `group:${first.id}`;
        const group = disclosure(
          key,
          calls.some((call) => expanded.get(`call:${call.id}`)),
        );
        return (
          <ActivityGroup
            key={first.id}
            calls={calls}
            group={group}
            callState={(id) => disclosure(`call:${id}`, false, calls.length > 1 ? key : undefined)}
          />
        );
      })}
    </div>
  ) : null;

  const indicator = summaryProgress ? (
    <span aria-hidden="true" className="truncate" title={summaryProgress}>
      <ShinyText
        text={summaryProgress}
        direction="right"
        className="max-w-full truncate align-bottom"
      />
    </span>
  ) : null;
  if (!activity)
    return indicator ? (
      <p className={`${activityLine} text-[13px] text-muted`}>
        <span role="status" className="sr-only">
          {summaryProgress}
        </span>
        {indicator}
      </p>
    ) : null;
  if (!showSummary) return activity;
  return (
    <WorkSummary
      progress={summaryProgress}
      label={
        indicator ??
        (row.role === 'duration' && row.seconds !== undefined
          ? `Worked for ${formatDuration(row.seconds)}`
          : row.role === 'duration' &&
              row.calls.some((call) => call.audioId || call.imageId || call.fileId)
            ? 'Worked'
            : 'Tool activity')
      }
      {...disclosure('summary', Array.from(expanded.values()).some(Boolean))}
    >
      {activity}
    </WorkSummary>
  );
}

function reviewingResultsLabel(groups: [ToolActivity, ...ToolActivity[]][]) {
  const latestResult = groups.at(-1)?.at(-1);
  if (!latestResult) return reviewingResultsStatus;

  return toolProgress({
    name: latestResult.name,
    target: latestResult.query ?? latestResult.target,
  });
}

function WorkSummary({
  children,
  label,
  progress,
  open,
  toggle,
}: DisclosureState & { children: ReactNode; label: ReactNode; progress?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 text-[13px] text-muted">
      {progress ? (
        <span role="status" className="sr-only">
          {progress}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={progress || undefined}
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className={activityButton}
      >
        {label}
        <ChevronRight
          size={13}
          aria-hidden="true"
          className={`${chevron} ${open ? 'rotate-90' : ''}`}
        />
      </button>
      <Disclosure id={id} open={open}>
        <section aria-label="Turn activity" className="mt-1 ml-2 border-l border-glass-edge pl-3">
          {children}
        </section>
      </Disclosure>
    </div>
  );
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes ? `${minutes}m ${remainder}s` : seconds ? `${seconds}s` : 'less than 1s';
}

function ActivityGroup({
  calls,
  group: { open, toggle },
  callState,
}: {
  calls: [ToolActivity, ...ToolActivity[]];
  group: DisclosureState;
  callState: (id: string) => DisclosureState;
}) {
  const first = calls[0];
  const name = first.name;
  const id = useId();
  const web = isWebSearch(name);
  const captions = toolCaption(name);
  const finished = calls.filter(({ result }) => result);
  const Icon = web ? Search : Wrench;
  if (calls.length === 1) return <ActivityCall call={first} showIcon {...callState(first.id)} />;

  return (
    <div className="grid w-full min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className={activityButton}
      >
        <Icon size={14} aria-hidden="true" className="shrink-0" />
        <span className="truncate">
          {!finished.length ? 'Tool call interrupted' : captions.complete}
          {finished.length > 1 ? ` · ${finished.length}` : ''}
        </span>
        <ChevronRight
          size={13}
          aria-hidden="true"
          className={`${chevron} ${open ? 'rotate-90' : ''}`}
        />
      </button>
      <Disclosure id={id} open={open}>
        <ul className="mt-1 ml-2 grid gap-1 border-l border-glass-edge pl-3">
          {calls.map((call) => (
            <li key={call.id} className="min-w-0">
              <ActivityCall call={call} {...callState(call.id)} />
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

function ActivityCall({
  call,
  showIcon = false,
  open,
  toggle,
}: DisclosureState & { call: ToolActivity; showIcon?: boolean }) {
  const id = useId();
  const result = call.result;
  const openDiff = useContext(OpenDiffContext);
  const patch = savedGitPatch(call.name, result?.output);
  const { complete } = toolCaption(call.name);
  const image = call.name === 'generate_image';
  const audio = call.name === 'generate_speech';
  const media = generatesMedia(call.name);
  const error = media ? generatedMediaError(call) : undefined;
  const hasDetails = media ? Boolean(call.imagePrompt || error) : Boolean(result);
  const Icon = image ? ImageIcon : audio ? AudioLines : isWebSearch(call.name) ? Search : Wrench;
  let label = complete;
  if (!result) label = image ? 'Image generation interrupted' : 'Interrupted';
  else if (result.failed) label = image ? 'Image generation failed' : `${complete} · failed`;
  else if (image && !call.imageId) label = 'Generated image unavailable';
  else if (audio && !call.audioId) label = 'Generated audio unavailable';
  const heading = (
    <>
      {showIcon ? <Icon size={14} aria-hidden="true" className="shrink-0" /> : null}
      <span className="truncate" title={call.query}>
        {label}
        {call.query ? ` for ${call.query}` : ''}
      </span>
    </>
  );

  return (
    <div className="grid w-full min-w-0">
      {hasDetails ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
          className={activityButton}
        >
          {heading}
          <ChevronRight
            size={12}
            className={`${chevron} ${open ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        </button>
      ) : (
        <p className={activityLine}>{heading}</p>
      )}
      {hasDetails ? (
        <Disclosure id={id} open={open}>
          <div className="pt-1">
            {media ? (
              <div className="ml-2 grid gap-1 border-l border-glass-edge pl-3">
                {call.imagePrompt ? (
                  <dl className="grid gap-0.5">
                    <dt className="text-xs font-medium">Prompt</dt>
                    <dd className="whitespace-pre-wrap wrap-anywhere">{call.imagePrompt}</dd>
                  </dl>
                ) : null}
                {error ? <p className="wrap-anywhere">{error}</p> : null}
              </div>
            ) : result ? (
              <>
                {patch && openDiff ? (
                  <Button size="sm" onClick={() => openDiff(patch)}>
                    View diff
                  </Button>
                ) : null}
                <ActivityResult output={result.output} web={isWebSearch(call.name)} />
              </>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

function ActivityResult({ output, web }: { output: unknown; web: boolean }) {
  const sources = web ? activitySources(output) : [];
  if (sources.length) {
    return (
      <ul aria-label="Sources" className="flex min-w-0 flex-wrap gap-1.5">
        {sources.map(({ url, title }) => (
          <li key={url} className="min-w-0 max-w-full">
            <a
              href={url}
              title={`${title}\n${url}`}
              onClick={(event) => {
                event.preventDefault();
                void window.jian.openLink(url).catch(() => {});
              }}
              className="flex min-w-0 max-w-56 items-center gap-1.5 rounded-full bg-glass px-2 py-1 transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              <Globe size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{title}</span>
            </a>
          </li>
        ))}
      </ul>
    );
  }

  const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
  return text ? (
    <pre className="max-h-56 overflow-auto rounded-lg bg-glass p-2 text-xs whitespace-pre-wrap wrap-anywhere">
      {text.slice(0, MAX_RESULT_LENGTH)}
      {text.length > MAX_RESULT_LENGTH ? '\n…' : ''}
    </pre>
  ) : (
    <p>No result content</p>
  );
}
