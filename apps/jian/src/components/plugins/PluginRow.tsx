import { BadgeCheck, GitBranch } from 'lucide-react';
import type { ReactNode } from 'react';
import { suspendedLine } from './PluginAccounts';
import { PluginMark } from './PluginMark';

const tones = {
  good: 'bg-good/15 text-good',
  bad: 'bg-bad/15 text-bad',
  quiet: 'bg-ink/5 text-muted',
};

/** A short word on how a row stands, such as Connected, beside its name. */
export function RowBadge({
  tone = 'good',
  children,
}: {
  tone?: keyof typeof tones;
  children: ReactNode;
}) {
  return (
    <span className={`rounded-full px-2 py-px text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

/**
 * One plugin of the listing: its mark, its name and what it gives, and how it stands. A native
 * plugin is marked as Jian's; an MCP server has the mark `mcp` and says how it is reached.
 */
export function PluginRow({
  mark,
  name,
  description,
  iconUrl,
  category,
  byline = `Plugin · By ${name}`,
  native = true,
  marketplace = false,
  badge,
  suspended = false,
  onOpen,
}: {
  /** The plugin's id, or `mcp` for an MCP server. */
  mark: string;
  name: string;
  description: string;
  iconUrl?: string | null;
  category?: string | null;
  byline?: string;
  /** Provided by Jian, as opposed to a server the owner added. */
  native?: boolean;
  /** This listing comes from a repository that is not part of Jian's verified catalog. */
  marketplace?: boolean;
  badge?: ReactNode;
  suspended?: boolean;
  onOpen: () => void;
}) {
  return (
    <li className="group min-w-0">
      <button
        type="button"
        onClick={onOpen}
        // The ground under a hovered row runs half a rem past the words on each side, so the words
        // themselves stay on the column's edge.
        className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-start gap-3 rounded-lg px-2 pt-3 text-left transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover focus-visible:outline-none"
      >
        <span className="mt-0.5 flex">
          <PluginMark id={mark} iconUrl={iconUrl} category={category} />
        </span>
        <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5 border-b border-glass-edge pb-3 group-last:border-transparent @min-[44rem]:group-[:nth-last-child(2):nth-child(odd)]:border-transparent">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[13px] font-medium">{name}</span>
            {native ? (
              <BadgeCheck
                size={14}
                role="img"
                aria-label="Provided by Jian"
                className="shrink-0 text-muted"
              />
            ) : null}
            {marketplace ? (
              <GitBranch
                size={14}
                role="img"
                aria-label="From marketplace"
                className="shrink-0 text-muted"
              />
            ) : null}
            {badge}
          </span>
          <span className="truncate text-xs text-muted">{description}</span>
          {suspended ? (
            <span className="text-xs text-bad">{suspendedLine(name)}</span>
          ) : (
            <span className="truncate text-xs text-muted/70">{byline}</span>
          )}
        </span>
      </button>
    </li>
  );
}

/** Plugins as rows parted by a hairline, in two columns where the page is wide enough. */
export function PluginRows({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="grid grid-cols-1 gap-1">
      <h2 className="text-sm font-medium">{label}</h2>
      <div className="@container">
        <ul className="grid grid-cols-2 gap-x-10 @max-[44rem]:grid-cols-1">{children}</ul>
      </div>
    </section>
  );
}
