'use client';

import type { MemoryConflict } from '@jian/contracts';
import { useId, useState } from 'react';
import { Markdown } from '../../components/ui/markdown';
import { Action, FilterSelect, Overlay, OverlayActions, surfaceCard, TextArea } from '../../kit';
import { agentPath } from '../../lib/navigation';
import { useAgent } from '../../lib/query/agent';
import { useActions } from '../../lib/workspace';
import { useRouter } from '../../platform/navigation';

const PAGE_SIZE = 60;

function MemoryReader({ title, text }: { title: string; text: string }) {
  const heading = useId();
  return (
    <section className={`${surfaceCard} flex min-h-0 min-w-0 flex-col overflow-hidden`}>
      <h3 id={heading} className="shrink-0 border-b border-line px-4 py-2.5 text-sm font-medium">
        {title}
      </h3>
      <section
        aria-labelledby={heading}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: A scrollable reader needs keyboard focus even without links.
        tabIndex={0}
        className="scroll-inset min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-3 focus-visible:outline-offset-[-2px]"
      >
        <div className="markdown min-w-0 text-sm leading-relaxed wrap-anywhere">
          <Markdown text={text} />
        </div>
      </section>
    </section>
  );
}

function Comparison({
  conflict,
  close,
  openMemory,
}: {
  conflict: MemoryConflict;
  close: () => void;
  openMemory: (key: string) => void;
}) {
  const { id } = useAgent();
  const { api, mutate, busy } = useActions();
  const router = useRouter();
  const [combining, setCombining] = useState(false);
  const [context, setContext] = useState('');
  const decide = (choice: 'accept' | 'dismiss' | 'both') =>
    void mutate(
      () =>
        api.resolveMemoryConflict(id, conflict.id, {
          choice,
          expectedVersion: conflict.version,
          ...(choice === 'both' ? { context } : {}),
        }),
      'Review complete.',
    );
  return (
    <>
      <div className="min-w-0 shrink-0">
        <h2 className="text-base font-semibold wrap-anywhere">{conflict.key}</h2>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted">
          <span>{conflict.reason}</span>
          <button
            type="button"
            className="hover:underline"
            onClick={() => openMemory(conflict.key)}
          >
            Open memory
          </button>
          {[...new Set(conflict.sources)].map((source, index) => (
            <button
              key={source}
              type="button"
              className="hover:underline"
              onClick={() => router.push(agentPath(id, `sessions/${source}`))}
            >
              Source conversation {index + 1} ↗
            </button>
          ))}
        </div>
      </div>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-2 gap-3 md:grid-cols-2 md:grid-rows-1">
        <MemoryReader title="Current" text={conflict.current} />
        <MemoryReader title="Proposed" text={conflict.proposal} />
      </div>
      {combining && (
        <div className="min-w-0 shrink-0">
          <TextArea
            rows={2}
            maxLength={4000}
            label="When do both apply?"
            value={context}
            onChange={(event) => setContext(event.target.value)}
          />
        </div>
      )}
      <OverlayActions>
        <Action tone="quiet" onClick={combining ? () => setCombining(false) : close}>
          {combining ? 'Back' : 'Back to graph'}
        </Action>
        {combining ? (
          <Action tone="primary" disabled={busy || !context.trim()} onClick={() => decide('both')}>
            Save combined text
          </Action>
        ) : (
          <>
            <Action disabled={busy} onClick={() => decide('dismiss')}>
              Keep current
            </Action>
            <Action disabled={busy} onClick={() => setCombining(true)}>
              Keep both
            </Action>
            <Action disabled={busy} tone="primary" onClick={() => decide('accept')}>
              Use proposal
            </Action>
          </>
        )}
      </OverlayActions>
    </>
  );
}

export function MemoryReview({
  active,
  conflicts,
  loading,
  failed,
  offset,
  more,
  navigate,
  retry,
  openMemory,
  close,
}: {
  active: boolean;
  conflicts: MemoryConflict[];
  loading: boolean;
  failed: boolean;
  offset: number;
  more: boolean;
  navigate: (offset: number) => void;
  retry: () => void;
  openMemory: (key: string) => void;
  close: () => void;
}) {
  const [selected, setSelected] = useState('');
  const conflict = conflicts.find(({ id }) => id === selected) ?? conflicts[0];
  return (
    <Overlay
      title="Review memories"
      size="comparison"
      open={active}
      onOpenChange={(open) => !open && close()}
    >
      <div className="flex h-full min-h-0 min-w-0 flex-col gap-3 px-7 py-4 phone:px-4">
        {(conflicts.length > 1 || more || offset > 0) && (
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
            {conflict && (
              <FilterSelect
                label="Pending review"
                value={conflict.id}
                options={conflicts.map(({ id, key, reason }) => ({
                  value: id,
                  label: key,
                  detail: reason,
                }))}
                onValueChange={setSelected}
                className="max-w-full"
              />
            )}
            {(more || offset > 0) && (
              <>
                <Action
                  size="field"
                  disabled={!offset}
                  onClick={() => navigate(offset - PAGE_SIZE)}
                >
                  Previous page
                </Action>
                <Action size="field" disabled={!more} onClick={() => navigate(offset + PAGE_SIZE)}>
                  Next page
                </Action>
              </>
            )}
          </div>
        )}
        {conflict ? (
          <Comparison key={conflict.id} conflict={conflict} close={close} openMemory={openMemory} />
        ) : (
          <>
            <div className="m-auto grid justify-items-center gap-3 text-sm text-muted">
              {loading ? (
                <p role="status">Loading reviews…</p>
              ) : failed ? (
                <>
                  <p role="alert">Could not load pending reviews.</p>
                  <Action onClick={retry}>Retry</Action>
                </>
              ) : (
                <p>No conflicts to review.</p>
              )}
            </div>
            <OverlayActions>
              <Action tone="quiet" onClick={close}>
                Back to graph
              </Action>
            </OverlayActions>
          </>
        )}
      </div>
    </Overlay>
  );
}
