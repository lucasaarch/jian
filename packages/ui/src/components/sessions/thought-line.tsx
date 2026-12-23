'use client';

import {
  ArrowUpRight,
  AudioLines,
  Check,
  ChevronRight,
  CircleAlert,
  Globe,
  ImageIcon,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import { Fragment, type ReactNode, useId, useState } from 'react';
import type { OrbState } from 'thinking-orbs';
import { Action } from '../../kit/action';
import { Disclosure } from '../../kit/disclosure';
import { Overlay, OverlayActions } from '../../kit/overlay';
import { ShinyText } from '../../kit/shiny-text';
import { StatusPill } from '../../kit/status-pill';
import type { CodeDiff } from '../../lib/api';
import { CodeBlock } from '../ui/code-block';
import { highlightLines } from '../ui/highlight';
import { activitySources, isWebSearch, toolCaption } from './activity-labels';
import { FileDiff } from './code-change';
import { type FullStep, useFullStep } from './step-details';

/** One line of the trace. A step that went wrong stays in it, marked, with what went wrong. */
export type ThoughtStep = {
  key: string;
  name?: string;
  text: string;
  status: 'running' | 'done' | 'failed';
  /** How it ended badly, in a word or two beside it. */
  note?: string;
  /** What went wrong, in full, as the tool or the server said it. */
  detail?: string;
  output?: { text?: string; truncated?: boolean };
  imagePrompt?: string;
  diff?: CodeDiff;
  /** The list cut this tool: what it shows is a preview, and opening it reads the whole step. */
  brief?: boolean;
  /** The turn that called it, by which its whole step is read: a call id is only its model's. */
  run?: string;
};

const activityLine =
  '-ml-1 flex min-h-6 min-w-0 max-w-full items-center gap-2 rounded-lg px-1 py-0.5 text-left leading-5';
const activityButton = `${activityLine} justify-self-start transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent`;
const chevron = 'shrink-0 motion-safe:transition-transform';

function activityIcon(name?: string) {
  if (name === 'generate_image') return ImageIcon;
  if (name === 'generate_speech') return AudioLines;
  return name && isWebSearch(name) ? Search : Wrench;
}

function StepLine({
  step,
  showIcon,
  children,
}: {
  step: ThoughtStep;
  showIcon: boolean;
  children?: ReactNode;
}) {
  const Icon = activityIcon(step.name);
  const label = step.text;
  return (
    <>
      {showIcon && <Icon size={14} aria-hidden="true" className="shrink-0" />}
      <span className="min-w-0 whitespace-normal wrap-anywhere">
        {step.status === 'running' ? <ShinyText>{label}</ShinyText> : label}
      </span>
      {step.status === 'failed' && (
        <StatusPill tone="bad" compact>
          {step.note || 'Failed'}
        </StatusPill>
      )}
      {children}
    </>
  );
}

function failureSummary(detail: string) {
  const text = detail.trim();
  let message: unknown = text;
  if (/^[{["]/.test(text)) {
    try {
      const value = JSON.parse(text);
      message =
        typeof value === 'string'
          ? value
          : (value?.message ?? value?.error?.message ?? value?.error ?? value?.code);
    } catch {
      // A shortened JSON preview can be incomplete until the full step arrives.
      message = undefined;
    }
  }
  if (typeof message !== 'string' || !message.trim()) return 'View error details';
  const first = message.trim().split('\n', 1)[0] ?? '';
  return first.length > 240 ? `${first.slice(0, 239)}…` : first;
}

function FailurePreview({
  step,
  onFailure,
}: {
  step: ThoughtStep;
  onFailure: (step: ThoughtStep) => void;
}) {
  const summary = failureSummary(step.detail ?? '');
  return (
    <button
      type="button"
      className="thought-error"
      aria-haspopup="dialog"
      aria-label={`Error details for ${step.text}: ${summary}`}
      onClick={() => onFailure(step)}
    >
      <CircleAlert size={14} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />
      <span className="min-w-0 line-clamp-2 wrap-anywhere">{summary}</span>
      <ArrowUpRight size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
    </button>
  );
}

function FailureDetail({ detail }: { detail: string }) {
  try {
    const result: unknown = JSON.parse(detail);
    return (
      <CodeBlock
        text={JSON.stringify(result, null, 2)}
        language="json"
        variant="inset"
        showWrap={false}
      />
    );
  } catch {
    return <CodeBlock text={detail} language="text" variant="inset" showWrap={false} />;
  }
}

/** Whole seconds keep the activity clock quiet while the conversation is moving. */
const lasted = (seconds: number) =>
  seconds < 60
    ? `${Math.floor(seconds)}s`
    : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;

const spoken = (seconds: number) =>
  seconds < 60
    ? `${Math.round(seconds)} seconds`
    : `${Math.floor(seconds / 60)} minutes ${Math.floor(seconds % 60)} seconds`;

const at = (moment?: string | number) =>
  moment === undefined ? undefined : typeof moment === 'number' ? moment : Date.parse(moment);

/** How the whole of a tool cut for the list is coming along, under its preview. */
function Reading({ state }: { state: FullStep['state'] }) {
  if (state === 'failed') {
    return (
      <p role="status" className="thought-truncated">
        The full details could not be read.
      </p>
    );
  }
  if (state !== 'reading') return null;
  return (
    <div role="status" className="text-xs text-muted">
      <ShinyText>Reading the full details…</ShinyText>
    </div>
  );
}

/** Its body is built only while the tool is open: a long trace holds only the lines in view. */
function ToolStepItem({
  step: line,
  showIcon,
  onFailure,
}: {
  step: ThoughtStep;
  showIcon: boolean;
  onFailure: (step: ThoughtStep) => void;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  // A tool the list cut reads its whole step the first time it opens.
  const { step, state } = useFullStep(line, shown);
  const media = step.name === 'generate_image' || step.name === 'generate_speech';
  const showOutput =
    step.status === 'done' ||
    (step.status === 'failed' && step.output?.text?.trim() && step.output.text !== step.detail);
  const hasDetails =
    step.brief || step.diff || step.detail || step.imagePrompt || (!media && showOutput);

  return (
    <li className="w-full min-w-0" data-status={step.status}>
      {hasDetails ? (
        <div className="thought-tool">
          <button
            type="button"
            className={activityButton}
            aria-expanded={shown}
            aria-controls={id}
            onClick={() => setShown(!shown)}
          >
            <StepLine step={step} showIcon={showIcon}>
              <ChevronRight
                size={12}
                className={`${chevron} ${shown ? 'rotate-90' : ''}`}
                aria-hidden="true"
              />
            </StepLine>
          </button>
          <Disclosure id={id} open={shown}>
            <div className="thought-tool-body">
              {step.detail && <FailurePreview step={step} onFailure={onFailure} />}
              {media ? (
                step.imagePrompt && (
                  <div className="ml-2 grid gap-1 border-l border-glass-edge pl-3">
                    <dl className="grid gap-0.5">
                      <dt className="text-xs font-medium">Prompt</dt>
                      <dd className="whitespace-pre-wrap wrap-anywhere">{step.imagePrompt}</dd>
                    </dl>
                  </div>
                )
              ) : showOutput ? (
                <ActivityResult
                  output={step.output}
                  web={Boolean(step.name && isWebSearch(step.name))}
                />
              ) : null}
              <Reading state={state} />
              {step.diff &&
                // A brief diff has its hunks but none of their lines: never drawn empty.
                (!step.brief ? (
                  <FileDiff diff={step.diff} open={false} />
                ) : (
                  state !== 'reading' && (
                    <p className="thought-truncated">{step.diff.path}: lines not loaded.</p>
                  )
                ))}
            </div>
          </Disclosure>
        </div>
      ) : (
        // Nothing was recorded to open: a line of the trace, with nothing that offers.
        <div className={activityLine}>
          <StepLine step={step} showIcon={showIcon} />
        </div>
      )}
    </li>
  );
}

const MAX_RESULT_LENGTH = 12_000;

function ActivityResult({ output, web }: { output: ThoughtStep['output']; web: boolean }) {
  const sources = web ? activitySources(output?.text) : [];
  if (sources.length) {
    return (
      <ul aria-label="Sources" className="flex min-w-0 flex-wrap gap-1.5">
        {sources.map(({ url, title }) => (
          <li key={url} className="min-w-0 max-w-full">
            <a
              href={url}
              title={`${title}\n${url}`}
              target="_blank"
              rel="noreferrer"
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

  let text = output?.text;
  if (!text) return <p>No result content</p>;

  const json = /^\s*[[{]/.test(text);
  if (json && !output?.truncated && text.length <= MAX_RESULT_LENGTH) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // Structured results can also arrive as plain text.
    }
  }

  const lines = highlightLines(text.slice(0, MAX_RESULT_LENGTH), json ? 'json' : undefined);
  return (
    <pre className="activity-result max-h-56 overflow-auto rounded-lg bg-[color-mix(in_srgb,var(--ink)_3%,transparent)] p-2 text-xs whitespace-pre-wrap wrap-anywhere text-ink">
      {lines.map((line, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Result lines stay in their original order.
        <Fragment key={row}>
          {row > 0 ? '\n' : ''}
          {line.map(({ className, text }, index) =>
            className ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: Tokens are positional within a line.
              <span key={index} className={className}>
                {text}
              </span>
            ) : (
              text
            ),
          )}
        </Fragment>
      ))}
      {output?.truncated || text.length > MAX_RESULT_LENGTH ? '\n…' : ''}
    </pre>
  );
}

function ActivityGroup({
  calls,
  onFailure,
}: {
  calls: [ThoughtStep, ...ThoughtStep[]];
  onFailure: (step: ThoughtStep) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const first = calls[0];
  const failures = calls.filter((call) => call.status === 'failed').length;
  const Icon = activityIcon(first.name);
  const label = first.name ? toolCaption(first.name).complete : first.text;
  return (
    <li className="grid w-full min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={activityButton}
      >
        <Icon size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 whitespace-normal wrap-anywhere">
          {label} · {calls.length}
        </span>
        {!open && failures > 0 && (
          <StatusPill tone="bad" compact>
            {failures} failed
          </StatusPill>
        )}
        <ChevronRight
          size={13}
          aria-hidden="true"
          className={`${chevron} ${open ? 'rotate-90' : ''}`}
        />
      </button>
      <Disclosure id={id} open={open}>
        <ul className="mt-1 ml-2 grid gap-1 border-l border-glass-edge pl-3">
          {calls.map((step) => (
            <ToolStepItem key={step.key} step={step} showIcon={false} onFailure={onFailure} />
          ))}
        </ul>
      </Disclosure>
    </li>
  );
}

/**
 * Activity and outcome share one fixed gutter, so settling never moves the label.
 */
export function WorkMark({
  working,
  failed = false,
  orb = 'composing',
}: {
  working: boolean;
  failed?: boolean;
  orb?: OrbState;
}) {
  if (working)
    return (
      <span className="work-mark" data-working data-activity={orb} aria-hidden="true">
        <span className="work-spinner" />
      </span>
    );

  return (
    <span className="work-mark" data-failed={failed || undefined} aria-hidden="true">
      {failed ? <X size={14} strokeWidth={2.6} /> : <Check size={14} strokeWidth={2.6} />}
    </span>
  );
}

/**
 * What the agent is doing, as one line that breathes while it works and settles into how long
 * it took. The steps it went through fold beneath it, open while it works
 * and folded once it is done, a click away.
 *
 * The time comes from the run's own timestamps, not from when this line was drawn, so a reload
 * or an old turn shows how long the work took instead of starting again from zero.
 */
export function ThoughtLine({
  working,
  label = 'Thinking…',
  doneLabel,
  orb = 'composing',
  steps = [],
  startedAt,
  finishedAt,
  failed = false,
  after,
  spoken: said,
}: {
  working: boolean;
  /** It ended without finishing: the settled mark is a cross, not a check. */
  failed?: boolean;
  label?: string;
  doneLabel?: string;
  orb?: OrbState;
  steps?: ThoughtStep[];
  startedAt?: string | number;
  /** When the work ended; a settled line without it ends at its last known moment. */
  finishedAt?: string | number;
  /** What follows the clock in the head, such as the countdown to a retry. */
  after?: ReactNode;
  /** What a screen reader hears after the label while it works: what `after` shows, in words. */
  spoken?: string;
}) {
  // Nothing opens itself, not even an in-progress run; each tool's details are independently folded.
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<{ step: ThoughtStep; open: boolean }>();
  const showFailure = (step: ThoughtStep) => setFailure({ step, open: true });
  const closeFailure = () => setFailure((current) => current && { ...current, open: false });
  const trace = useId();
  const start = at(startedAt);
  const end = at(finishedAt);
  const seconds = (now: number) => (start === undefined ? 0 : Math.max(0, (now - start) / 1000));

  const settled = start !== undefined ? seconds(end ?? Date.now()) : undefined;
  const foldable = steps.length > 0;
  const summary =
    doneLabel ??
    (steps.length ? `${steps.length} tool ${steps.length === 1 ? 'call' : 'calls'}` : 'Activity');
  const current = working
    ? label
    : settled
      ? `Worked for ${lasted(settled)}`
      : steps.length && !doneLabel
        ? 'Agent activity'
        : summary;

  const groups: [ThoughtStep, ...ThoughtStep[]][] = [];
  for (const step of steps) {
    const previous = groups.at(-1);
    const name = step.name;
    if (
      name &&
      name !== 'generate_image' &&
      name !== 'generate_speech' &&
      previous &&
      (previous[0].name === name ||
        (previous[0].name && isWebSearch(previous[0].name) && isWebSearch(name)))
    ) {
      previous.push(step);
    } else {
      groups.push([step]);
    }
  }

  return (
    <div className="thought-line" data-working={working || undefined} data-open={open || undefined}>
      <button
        type="button"
        className={`thought-head ${activityButton}`}
        aria-expanded={foldable ? open : undefined}
        aria-controls={foldable ? trace : undefined}
        disabled={!foldable}
        onClick={() => setOpen((value) => !value)}
      >
        {failed && <WorkMark working={false} failed orb={orb} />}
        <span key={current} className="thought-label" aria-hidden="true">
          {working ? <ShinyText className="max-w-full align-bottom">{current}</ShinyText> : current}
        </span>
        {after}
        {foldable && (
          <ChevronRight
            size={13}
            className={`${chevron} ${open ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        )}
        <span className="sr-only" role="status">
          {working || settled === undefined
            ? working && said
              ? `${current} · ${said}`
              : current
            : `${summary} · ${spoken(settled)}`}
        </span>
      </button>
      {foldable && (
        <Disclosure id={trace} open={open}>
          <section
            aria-label="Agent activity"
            className="thought-trace mt-1 ml-2 border-l border-glass-edge pl-3"
          >
            <ol className="grid min-w-0 justify-items-start gap-1.5 text-[13px] text-muted">
              {groups.map((calls) =>
                calls.length === 1 ? (
                  <ToolStepItem
                    key={calls[0].key}
                    step={calls[0]}
                    showIcon
                    onFailure={showFailure}
                  />
                ) : (
                  <ActivityGroup key={calls[0].key} calls={calls} onFailure={showFailure} />
                ),
              )}
            </ol>
          </section>
        </Disclosure>
      )}
      <Overlay
        open={failure?.open ?? false}
        onOpenChange={(open) => {
          if (!open) closeFailure();
        }}
        onOpenChangeComplete={(open) => {
          // Keep the message and its portaled actions in place while the popup fades out.
          if (!open) setFailure((current) => (current?.open ? current : undefined));
        }}
        title={failure ? `Tool error: ${failure.step.text}` : 'Tool error'}
        size="page"
      >
        {failure?.step.detail && (
          <div className="overlay-body">
            <OverlayActions>
              <Action tone="primary" onClick={closeFailure}>
                OK
              </Action>
            </OverlayActions>
            <FailureDetail detail={failure.step.detail} />
          </div>
        )}
      </Overlay>
    </div>
  );
}
