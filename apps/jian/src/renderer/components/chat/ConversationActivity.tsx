import {
  AudioLines,
  ChevronDown,
  ChevronRight,
  Globe,
  ImageIcon,
  LoaderCircle,
  Search,
  Wrench,
} from 'lucide-react';
import { useId, useState } from 'react';
import {
  activitySources,
  generatedMediaError,
  isWebSearch,
  type ToolActivity,
  toolCaption,
} from '../../lib/chat/activity';
import { Disclosure } from '../ui/Disclosure';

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

export function ConversationLiveActivity({
  calls,
  live,
  status,
}: {
  calls: readonly ToolActivity[];
  live: boolean;
  status?: string;
}) {
  const [open, setOpen] = useState(false);
  const pending = live ? calls.findLast(({ result }) => !result) : undefined;
  if (status || pending) {
    return (
      <p role="status" className={`${activityLine} text-[13px] text-muted`}>
        {pending && !status ? (
          <LoaderCircle
            size={14}
            aria-hidden="true"
            className="shrink-0 motion-safe:animate-spin"
          />
        ) : null}
        <span className="truncate" title={pending?.query}>
          {status ??
            (pending &&
              `${toolCaption(pending.name).active}${pending.query ? ` for ${pending.query}` : ''}…`)}
        </span>
      </p>
    );
  }
  const first = calls[0];
  if (!first) return null;
  const singleGroup =
    calls.length === 1 ||
    (!generatesMedia(first.name) && calls.every(({ name }) => sameTool(first.name, name)));
  return singleGroup ? (
    <ConversationActivity calls={calls} />
  ) : (
    <WorkSummary calls={calls} open={open} onOpenChange={setOpen} />
  );
}

export function ConversationWorkSummary({
  calls,
  seconds,
}: {
  calls: readonly ToolActivity[];
  seconds?: number;
}) {
  const [open, setOpen] = useState(false);
  return <WorkSummary calls={calls} seconds={seconds} open={open} onOpenChange={setOpen} />;
}

function WorkSummary({
  calls,
  seconds,
  open,
  onOpenChange,
}: {
  calls: readonly ToolActivity[];
  seconds?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const label = seconds === undefined ? 'Tool activity' : `Worked for ${formatDuration(seconds)}`;
  return (
    <div className="grid min-w-0 text-[13px] text-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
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
          <ConversationActivity calls={calls} />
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

function ConversationActivity({ calls }: { calls: readonly ToolActivity[] }) {
  const groups: ToolActivity[][] = [];
  for (const call of calls) {
    const last = groups.at(-1);
    if (last && !generatesMedia(call.name) && sameTool(last[0]?.name ?? '', call.name)) {
      last.push(call);
    } else groups.push([call]);
  }

  return (
    <div className="grid min-w-0 justify-items-start gap-1.5 text-[13px] text-muted">
      {groups.map(
        ([first, ...rest]) =>
          first && <ActivityGroup key={first.id} calls={[first, ...rest]} name={first.name} />,
      )}
    </div>
  );
}

function ActivityGroup({ calls, name }: { calls: ToolActivity[]; name: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const web = isWebSearch(name);
  const captions = toolCaption(name);
  const finished = calls.filter(({ result }) => result);
  const Icon = web ? Search : Wrench;
  const first = calls[0];
  if (calls.length === 1 && first) return <ActivityCall call={first} showIcon />;

  return (
    <div className="grid w-full min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={activityButton}
      >
        <Icon size={14} aria-hidden="true" className="shrink-0" />
        <span className="truncate">
          {!finished.length ? 'Tool call interrupted' : captions.complete}
          {finished.length > 1 ? ` · ${finished.length}` : ''}
        </span>
        <ChevronDown
          size={13}
          aria-hidden="true"
          className={`${chevron} ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <Disclosure id={id} open={open}>
        <ul className="mt-1 ml-2 grid gap-1 border-l border-glass-edge pl-3">
          {calls.map((call) => (
            <li key={call.id} className="min-w-0">
              <ActivityCall call={call} />
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

function ActivityCall({ call, showIcon = false }: { call: ToolActivity; showIcon?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const result = call.result;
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
          onClick={() => setOpen(!open)}
          className={activityButton}
        >
          {heading}
          <ChevronDown
            size={12}
            className={`${chevron} ${open ? 'rotate-180' : ''}`}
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
              <ActivityResult output={result.output} web={isWebSearch(call.name)} />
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
