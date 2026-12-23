'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Brain, Sparkles } from 'lucide-react';
import { useState } from 'react';
import {
  Action,
  HoverTip,
  Overlay,
  OverlayActions,
  SkeletonLine,
  StatusPill,
  surfaceCard,
} from '../../kit';
import { panelApi } from '../../lib/query/client';
import { keys } from '../../lib/query/keys';

export function RecallAction({ profileId, runId }: { profileId: string; runId: string }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: [...keys.memories(profileId), 'run', runId],
    queryFn: () => panelApi().runMemories(profileId, runId),
    enabled: open,
  });
  return (
    <>
      <HoverTip tip="Memories">
        <button
          type="button"
          className="message-tool"
          aria-label="Memories"
          onClick={() => setOpen(true)}
        >
          <Brain size={14} />
        </button>
      </HoverTip>
      <Overlay open={open} onOpenChange={setOpen} title="Memories in this turn" size="form">
        <div className="grid gap-3 overlay-body">
          <div className="flex items-center justify-between gap-3 text-xs text-muted">
            <p className="m-0">Memories recalled while generating this response</p>
            {query.data && <StatusPill>{query.data.length} recalled</StatusPill>}
          </div>
          {query.isPending && (
            <div
              role="status"
              aria-label="Loading memories"
              className={`${surfaceCard} grid gap-3 p-3.5`}
            >
              <SkeletonLine className="w-40" />
              <SkeletonLine />
              <SkeletonLine className="w-3/4" />
            </div>
          )}
          {query.error && (
            <div role="alert" className={`${surfaceCard} grid gap-1 p-3.5`}>
              <p className="m-0 text-[13px] font-medium">Memories could not be loaded</p>
              <p className="m-0 text-xs text-muted">Close this dialog and try again.</p>
            </div>
          )}
          {query.data?.length === 0 && (
            <div className={`${surfaceCard} grid justify-items-center gap-2 px-5 py-8 text-center`}>
              <Brain size={20} className="text-muted" aria-hidden="true" />
              <p className="m-0 text-[13px] font-medium">No memories are available</p>
              <p className="m-0 max-w-xs text-xs leading-relaxed text-muted">
                Memories used by this turn may have since been removed.
              </p>
            </div>
          )}
          {query.data?.map((memory) => (
            <article
              className={`${surfaceCard} grid min-w-0 gap-3 p-3.5 [overflow-wrap:anywhere]`}
              key={memory.key + memory.version}
            >
              <header className="flex min-w-0 items-center gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-glass-press text-muted">
                  <Brain size={16} aria-hidden="true" />
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <h3 className="m-0 truncate text-[13px] font-medium" title={memory.key}>
                    {memory.key}
                  </h3>
                </div>
              </header>

              {(memory.reason || memory.path.length > 0) && (
                <section className="grid gap-2 border-t border-glass-edge pt-2.5">
                  <h4 className="m-0 flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Sparkles size={13} aria-hidden="true" />
                    Why it was called
                  </h4>
                  {memory.reason && (
                    <p className="m-0 text-xs leading-relaxed text-muted">{memory.reason}</p>
                  )}
                  {memory.path.map((link) => (
                    <div
                      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted"
                      key={link.id}
                    >
                      <span className="max-w-full rounded-sm bg-glass-press px-1.5 py-0.5 text-ink/80">
                        {link.source}
                      </span>
                      <ArrowRight size={12} className="shrink-0" aria-hidden="true" />
                      <span className="max-w-full rounded-sm bg-glass-press px-1.5 py-0.5 text-ink/80">
                        {link.relation.replaceAll('_', ' ')}
                      </span>
                      <ArrowRight size={12} className="shrink-0" aria-hidden="true" />
                      <span className="max-w-full rounded-sm bg-glass-press px-1.5 py-0.5 text-ink/80">
                        {link.target}
                      </span>
                    </div>
                  ))}
                </section>
              )}
            </article>
          ))}
        </div>
        <OverlayActions>
          <Action tone="quiet" onClick={() => setOpen(false)}>
            Done
          </Action>
        </OverlayActions>
      </Overlay>
    </>
  );
}
