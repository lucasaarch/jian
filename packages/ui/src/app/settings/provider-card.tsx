'use client';

import { Check, Plus } from 'lucide-react';
import { StatusPill } from '../../kit';
import { ProviderTitle } from './provider-title';

/** The shared connection card for model providers and external services. */
export function ProviderCard({
  kind,
  name,
  state,
  summary,
  onConfigure,
}: {
  kind: string;
  name: string;
  state: 'connected' | 'unreachable' | undefined;
  summary?: string;
  onConfigure: () => void;
}) {
  return (
    <article className="grid min-w-0 grid-cols-1 overflow-hidden rounded-lg border border-glass-edge bg-glass-hover">
      <button
        type="button"
        aria-label={`Configure ${name}`}
        onClick={onConfigure}
        className="group flex min-h-14 min-w-0 items-center gap-3 px-3.5 text-left transition-colors hover:bg-glass-press focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span className="grid size-7 shrink-0 place-items-center text-ink" aria-hidden="true">
          <ProviderTitle kind={kind}>{null}</ProviderTitle>
        </span>
        <span className="grid min-w-0 flex-1">
          <span className="truncate text-sm font-medium text-ink">{name}</span>
          {state !== 'connected' && summary && (
            <span className="truncate text-xs text-muted">{summary}</span>
          )}
        </span>
        {state === 'connected' && <StatusPill tone="good">Connected</StatusPill>}
        {state === 'unreachable' && <StatusPill tone="bad">Unreachable</StatusPill>}
        {state === 'connected' ? (
          <Check size={16} className="shrink-0 text-good" aria-hidden="true" />
        ) : (
          <Plus
            size={16}
            className="shrink-0 text-muted transition-colors group-hover:text-ink"
            aria-hidden="true"
          />
        )}
      </button>
    </article>
  );
}
