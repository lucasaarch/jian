import { BadgeCheck } from 'lucide-react';
import { suspendedLine } from './PluginAccounts';
import { PluginMark } from './PluginMark';

/**
 * One plugin of the listing: its mark, its name and what it gives, whether it is connected, and
 * whether its service suspended what it was connected with.
 */
export function PluginRow({
  id,
  name,
  description,
  connected,
  suspended,
  onOpen,
}: {
  id: string;
  name: string;
  description: string;
  connected: boolean;
  suspended: boolean;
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
          <PluginMark id={id} />
        </span>
        <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5 border-b border-glass-edge pb-3 group-last:border-transparent @min-[44rem]:group-[:nth-last-child(2):nth-child(odd)]:border-transparent">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[13px] font-medium">{name}</span>
            <BadgeCheck
              size={14}
              role="img"
              aria-label="Provided by Jian"
              className="shrink-0 text-muted"
            />
            {connected ? (
              <span className="rounded-full bg-good/15 px-2 py-px text-[11px] font-medium text-good">
                Connected
              </span>
            ) : null}
          </span>
          <span className="truncate text-xs text-muted">{description}</span>
          {suspended ? (
            <span className="text-xs text-bad">{suspendedLine(name)}</span>
          ) : (
            <span className="truncate text-xs text-muted/70">Plugin · By {name}</span>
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
