'use client';

import { ArrowUpRight, Brain, LoaderCircle, MessageSquare } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { type ReactNode, useId, useState } from 'react';
import { Fold, FoldChevron, StatusPill, surfaceCard } from '../kit';
import type { GatewayApi } from '../lib/api';
import { conversationName } from '../lib/conversation-name';
import { useAgents, useContacts, useProjects, useSessions } from '../lib/query/agent';

type Report = Awaited<ReturnType<GatewayApi['learningReviews']>>[number];
type Source = Report['sources'][number];
type Review = Omit<Report, 'sources'> & {
  sources: Array<
    Pick<Source, 'runId' | 'sessionId'> & Partial<Pick<Source, 'title' | 'startedAt'>>
  >;
};
const timestamp = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function count(n: number, noun: string) {
  return `${n}\u00a0${n === 1 ? noun : noun === 'memory' ? 'memories' : `${noun}s`}`;
}

function summary(review: Review) {
  const items = review.items;
  if (!items) return 'Learning review';
  const parts = [
    items.memories && count(items.memories, 'memory'),
    items.skills && count(items.skills, 'skill'),
    items.turns && count(items.turns, 'turn'),
  ].filter(Boolean);
  if (!parts.length) return 'Learning review';
  const verb =
    review.status === 'running'
      ? 'Reviewing '
      : review.status === 'completed' && !review.pending && !review.followUps?.length
        ? 'Reviewed '
        : '';
  return (
    <>
      <span className="@max-sm:sr-only">{verb}</span>
      {parts.join(' · ')}
    </>
  );
}

function Result({ review: r }: { review: Review }) {
  if (r.memoryConflicts) return <StatusPill tone="warn">Needs review</StatusPill>;
  if (r.status !== 'completed')
    return (
      <StatusPill tone={r.status === 'failed' ? 'bad' : 'quiet'}>
        {r.status.charAt(0).toUpperCase() + r.status.slice(1)}
      </StatusPill>
    );
  if (r.proposals.length) return <StatusPill tone="warn">Needs approval</StatusPill>;
  if (r.pending)
    return (
      <StatusPill>
        {r.followUps?.some((f) => f.state === 'active')
          ? 'Resumed'
          : r.followUps
            ? 'Auto-retry'
            : 'Unfinished in this run'}
      </StatusPill>
    );
  if (r.followUps?.some((f) => f.state === 'completed'))
    return <StatusPill tone="good">Completed later</StatusPill>;
  if (r.followUps?.length && !r.changes.length) return <StatusPill>Closed</StatusPill>;
  if (r.changes.length)
    return <StatusPill tone="good">{count(r.changes.length, 'update')}</StatusPill>;
  return <StatusPill>No changes</StatusPill>;
}

function Details({
  review: r,
  openSession,
}: {
  review: Review;
  openSession: (id: string) => void;
}) {
  const sessions = useSessions();
  const contacts = useContacts();
  const projects = useProjects();
  const profiles = useAgents();
  const sources = [...new Map(r.sources.map((s) => [s.sessionId, s])).values()].sort((a, b) =>
    (b.startedAt ?? '').localeCompare(a.startedAt ?? ''),
  );
  return (
    <div className="border-t border-glass-edge">
      {r.followUps?.length ? (
        <section
          aria-label="Follow-up"
          className="grid gap-2 border-b border-glass-edge px-4 py-3 text-xs text-muted"
        >
          {r.followUps.map((item) => (
            <div key={item.item} className="grid gap-1">
              <span className="truncate font-medium text-ink">
                {item.kind === 'turn'
                  ? 'Conversation turn'
                  : item.kind === 'skill'
                    ? 'Skill'
                    : 'Memory'}
                {item.name && ` · ${item.name}`}
              </span>
              <p>
                {item.progress === 'read'
                  ? 'Read without a final decision.'
                  : item.progress === 'partial'
                    ? 'Partially read.'
                    : 'Not read in this run.'}{' '}
                {item.state === 'retry'
                  ? 'Learning will retry automatically.'
                  : item.state === 'active'
                    ? 'Learning is processing this item.'
                    : item.state === 'completed'
                      ? 'Completed in a later review.'
                      : 'No longer in the learning queue.'}
                {!r.memoryConflicts &&
                  !r.proposals.length &&
                  (item.state === 'retry' || item.state === 'completed') &&
                  ' No action needed.'}
              </p>
            </div>
          ))}
        </section>
      ) : (
        r.pending > 0 && (
          <p className="px-4 py-3 text-xs text-muted">
            This run left {count(r.pending, 'item')} unfinished. The gateway did not report the
            latest retry status.
          </p>
        )
      )}
      {sources.length > 0 && (
        <section className="px-2 py-2" aria-label="Source conversations">
          <h4 className="px-2 py-1 text-xs font-medium text-muted">Source conversations</h4>
          {sources.map((source) => {
            const session = sessions.find((s) => s.id === source.sessionId);
            // A review can predate a rename or come from a gateway that only sent IDs.
            const label =
              (session &&
                conversationName(
                  { ...session, title: session.title?.trim() || source.title?.trim() || null },
                  { projects, contacts, profiles },
                ).trim()) ||
              source.title?.trim() ||
              (source.startedAt
                ? `Conversation · ${timestamp.format(new Date(source.startedAt))}`
                : 'Untitled conversation');
            return (
              <button
                key={source.sessionId}
                type="button"
                title={label}
                onClick={() => openSession(source.sessionId)}
                className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover"
              >
                <MessageSquare size={14} aria-hidden className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <ArrowUpRight
                  size={14}
                  aria-hidden
                  className="shrink-0 text-muted group-hover:text-ink"
                />
              </button>
            );
          })}
        </section>
      )}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-xs text-muted tabular-nums ${sources.length ? 'border-t border-glass-edge' : ''}`}
      >
        <span className="min-w-0 truncate">{r.model ?? 'Conversation model'}</span>
        <span>{Math.round(r.durationMs / 1000).toLocaleString()}s</span>
        <span>{(r.inputTokens + r.outputTokens).toLocaleString()} tokens</span>
        {r.cachedTokens > 0 && <span>{r.cachedTokens.toLocaleString()} cached</span>}
      </div>
    </div>
  );
}

export function LearningReview({
  review,
  openSession,
  children,
}: {
  review: Review;
  openSession: (id: string) => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const id = useId();
  const reduced = useReducedMotion();
  const running = review.status === 'running';
  const Icon = running ? LoaderCircle : Brain;
  const date = new Date(review.createdAt);
  return (
    <article className={`${surfaceCard} @container min-w-0 overflow-hidden text-sm text-ink`}>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          setClosing(open && !reduced);
          setOpen(!open);
        }}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover"
      >
        <Icon
          size={16}
          aria-hidden
          className={`shrink-0 ${running ? 'motion-safe:animate-spin text-ink' : 'text-muted'}`}
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span className="font-medium">{summary(review)}</span>
          <Result review={review} />
          <time
            className="ml-auto text-xs whitespace-nowrap text-muted tabular-nums"
            dateTime={review.createdAt}
            title={date.toLocaleString()}
          >
            {timestamp.format(date)}
          </time>
        </span>
        <FoldChevron open={open} className="text-muted" />
      </button>
      {children}
      <div
        onTransitionEnd={(event) => {
          if (event.propertyName === 'grid-template-rows' && !open) setClosing(false);
        }}
      >
        <Fold open={open} id={id}>
          {(open || closing) && <Details review={review} openSession={openSession} />}
        </Fold>
      </div>
    </article>
  );
}
