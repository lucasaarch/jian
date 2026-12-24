'use client';

import { SquareTerminal, X } from 'lucide-react';
import { ScrollStrip } from '../../../kit';
import { type InspectorTab, useCrew } from '../../../lib/stores/crew';
import { terminalLabel } from './tabs';

/** Terminal sessions stay in the Inspector while another one is selected. */
export function TerminalSessionTabs({
  tabs,
  following,
}: {
  tabs: InspectorTab[];
  following?: string;
}) {
  const terminals = tabs.filter((tab) => tab.kind === 'terminal');
  if (terminals.length === 0) return null;

  return (
    <div className="flex h-10 shrink-0 items-center border-b border-glass-edge px-(--inspector-inset) pb-2">
      <ScrollStrip
        role="tablist"
        aria-label="Terminal sessions"
        active={following}
        className="flex min-w-0 items-center gap-1"
      >
        {terminals.map((tab) => {
          if (tab.kind !== 'terminal') return null;
          const name = terminalLabel(terminals, tab);
          const selected = tab.key === following;

          return (
            <div
              key={tab.key}
              className="flex shrink-0 items-center rounded-md transition-colors hover:bg-glass-hover data-[active=true]:bg-glass-press"
              data-active={selected}
            >
              <button
                type="button"
                role="tab"
                aria-label={name}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted transition-colors hover:text-ink aria-selected:text-ink"
                onClick={() => useCrew.getState().select(tab.key)}
              >
                <SquareTerminal size={13} aria-hidden="true" />
                {name}
              </button>
              <button
                type="button"
                aria-label={`Close ${name}`}
                className="mr-1 grid size-5 shrink-0 place-items-center rounded-full text-muted transition-colors hover:text-ink"
                onClick={() => {
                  const crew = useCrew.getState();
                  crew.remove(tab.key);
                  if (terminals.length === 1) useCrew.getState().close();
                }}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </ScrollStrip>
    </div>
  );
}
