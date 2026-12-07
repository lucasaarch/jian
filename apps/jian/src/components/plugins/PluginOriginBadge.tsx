import { BadgeCheck, GitBranch } from 'lucide-react';

/** A compact, vertically centered mark for where a plugin comes from. */
export function PluginOriginBadge({ origin }: { origin: 'jian' | 'marketplace' }) {
  const Icon = origin === 'jian' ? BadgeCheck : GitBranch;
  const label = origin === 'jian' ? 'Official Jian integration' : 'From marketplace';

  return (
    <span
      role="img"
      aria-label={label}
      className="inline-flex size-6 shrink-0 items-center justify-center text-muted"
    >
      <Icon size={17} aria-hidden="true" />
    </span>
  );
}
