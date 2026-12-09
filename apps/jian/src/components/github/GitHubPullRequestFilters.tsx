import { Popover } from '@base-ui/react/popover';
import { Check, SlidersHorizontal } from 'lucide-react';
import { popupSurface } from '../popup';
import { Tooltip } from '../Tooltip';
import {
  type PullRequestLayout,
  type PullRequestSection,
  type PullRequestSectionSelection,
  pullRequestSections,
} from './pullRequestFilters';

/** Filter controls for the Pull Requests toolbar. */
export function GitHubPullRequestFilters({
  layout,
  onLayoutChange,
  sections,
  onToggleSection,
}: {
  layout: PullRequestLayout;
  onLayoutChange: (layout: PullRequestLayout) => void;
  sections: PullRequestSectionSelection;
  onToggleSection: (section: PullRequestSection) => void;
}) {
  return (
    <Popover.Root>
      <Tooltip label="Pull request filters">
        <Popover.Trigger
          aria-label="Pull request filters"
          className="grid size-7 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <SlidersHorizontal aria-hidden="true" size={16} strokeWidth={1.5} />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
          <Popover.Popup aria-label="Pull request filters" className={`${popupSurface} w-72 p-1.5`}>
            <p className="px-2.5 py-2 text-muted">View</p>
            {(['compact', 'detailed'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={layout === value}
                onClick={() => onLayoutChange(value)}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left capitalize outline-none transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                {value}
                {layout === value ? <Check size={16} aria-hidden="true" /> : null}
              </button>
            ))}
            <div className="my-1.5 h-px bg-glass-edge" />
            <p className="px-2.5 py-2 text-muted">Sections</p>
            {pullRequestSections.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={sections[id]}
                onClick={() => onToggleSection(id)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left outline-none transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span>{label}</span>
                {sections[id] ? <Check size={16} aria-hidden="true" /> : null}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
