import { BadgeCheck, GitBranch } from 'lucide-react';
import type { ReactNode } from 'react';
import { CatalogRow } from '../CatalogRows';
import { suspendedLine } from './PluginAccounts';
import { PluginMark } from './PluginMark';

const tones = {
  good: 'bg-good/15 text-good',
  bad: 'bg-bad/15 text-bad',
  info: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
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
    <CatalogRow
      icon={<PluginMark id={mark} iconUrl={iconUrl} category={category} />}
      name={name}
      description={description}
      byline={suspended ? <span className="text-bad">{suspendedLine(name)}</span> : byline}
      badge={
        <>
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
        </>
      }
      onOpen={onOpen}
    />
  );
}
