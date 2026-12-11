import { ChevronDown, Globe, ImageIcon, LoaderCircle, Search, Wrench } from 'lucide-react';
import { useState } from 'react';
import {
  activitySources,
  imageGenerationError,
  isWebSearch,
  type ToolActivity,
  toolCaption,
} from '../../lib/chat/activity';

const MAX_RESULT_LENGTH = 12_000;

export function ConversationWorkSummary({
  calls,
  seconds,
}: {
  calls: readonly ToolActivity[];
  seconds?: number;
}) {
  const [open, setOpen] = useState(false);
  const label = seconds === undefined ? 'Tool activity' : `Worked for ${formatDuration(seconds)}`;
  if (!calls.length) return <p className="text-[13px] text-muted">{label}</p>;
  return (
    <div className="grid min-w-0 gap-1 text-[13px] text-muted">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ml-1 flex items-center gap-2 justify-self-start rounded-md px-1 py-1 transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        {label}
        <ChevronDown size={13} aria-hidden="true" className={open ? 'rotate-180' : ''} />
      </button>
      {open ? (
        <section
          aria-label="Turn activity"
          className="ml-2 border-l border-glass-edge pl-3 motion-safe:animate-[preview-in_140ms_ease-out_both]"
        >
          <ConversationActivity calls={calls} live={false} />
        </section>
      ) : null}
    </div>
  );
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes ? `${minutes}m ${remainder}s` : seconds ? `${seconds}s` : 'less than 1s';
}

export function ConversationActivity({
  calls,
  live,
}: {
  calls: readonly ToolActivity[];
  live: boolean;
}) {
  const groups: ToolActivity[][] = [];
  for (const call of calls) {
    const last = groups.at(-1);
    if (
      last &&
      call.name !== 'generate_image' &&
      (last[0]?.name === call.name || (isWebSearch(last[0]?.name ?? '') && isWebSearch(call.name)))
    ) {
      last.push(call);
    } else groups.push([call]);
  }

  return (
    <div className="grid min-w-0 justify-items-start gap-1.5 text-[13px] text-muted">
      {groups.map(
        ([first, ...rest]) =>
          first && (
            <ActivityGroup key={first.id} calls={[first, ...rest]} name={first.name} live={live} />
          ),
      )}
    </div>
  );
}

function ActivityGroup({
  calls,
  name,
  live,
}: {
  calls: ToolActivity[];
  name: string;
  live: boolean;
}) {
  const [open, setOpen] = useState(false);
  const web = isWebSearch(name);
  const captions = toolCaption(name);
  const pending = live ? calls.findLast(({ result }) => !result) : undefined;
  const finished = calls.filter(({ result }) => result);
  const Icon = web ? Search : Wrench;
  const first = calls[0];
  if (calls.length === 1 && first && !pending) return <ActivityCall call={first} showIcon />;

  return (
    <div className="grid w-full min-w-0 gap-1">
      {finished.length > 0 || !live ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-1 flex min-w-0 max-w-full justify-self-start items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Icon size={14} aria-hidden="true" className="shrink-0" />
          <span className="truncate">
            {!finished.length ? 'Tool call interrupted' : captions.complete}
            {finished.length > 1 ? ` · ${finished.length}` : ''}
          </span>
          <ChevronDown size={13} aria-hidden="true" className={open ? 'rotate-180' : ''} />
        </button>
      ) : null}
      {open ? (
        <ul className="ml-2 grid gap-2 border-l border-glass-edge pl-3 motion-safe:animate-[preview-in_140ms_ease-out_both]">
          {calls
            .filter(({ result }) => result || !live)
            .map((call) => (
              <li key={call.id} className="min-w-0">
                <ActivityCall call={call} />
              </li>
            ))}
        </ul>
      ) : null}
      {pending ? (
        <p
          role="status"
          className="flex min-w-0 items-center gap-2 py-1 motion-safe:animate-[preview-in_140ms_ease-out_both]"
        >
          <LoaderCircle
            size={14}
            aria-hidden="true"
            className="shrink-0 motion-safe:animate-spin"
          />
          <span className="truncate" title={pending.query}>
            {captions.active}
            {pending.query ? ` for ${pending.query}` : ''}…
          </span>
        </p>
      ) : null}
    </div>
  );
}

function ActivityCall({ call, showIcon = false }: { call: ToolActivity; showIcon?: boolean }) {
  const [open, setOpen] = useState(false);
  const result = call.result;
  const { complete } = toolCaption(call.name);
  const image = call.name === 'generate_image';
  const error = image ? imageGenerationError(call) : undefined;
  const hasDetails = image ? Boolean(call.imagePrompt || error) : Boolean(result);
  const Icon = image ? ImageIcon : isWebSearch(call.name) ? Search : Wrench;
  let label = complete;
  if (!result) label = image ? 'Image generation interrupted' : 'Interrupted';
  else if (result.failed) label = image ? 'Image generation failed' : `${complete} · failed`;
  else if (image && !call.imageId) label = 'Generated image unavailable';
  const row =
    'flex min-w-0 max-w-full justify-self-start items-center gap-1.5 rounded-md px-1 py-0.5 text-left';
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
    <div className="grid w-full min-w-0 gap-1">
      {hasDetails ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`${row} hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent`}
        >
          {heading}
          <ChevronDown size={12} className={open ? 'rotate-180' : ''} aria-hidden="true" />
        </button>
      ) : (
        <p className={row}>{heading}</p>
      )}
      {open ? (
        image ? (
          <div className="ml-2 grid gap-1 border-l border-glass-edge pl-3 motion-safe:animate-[preview-in_140ms_ease-out_both]">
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
        ) : null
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
