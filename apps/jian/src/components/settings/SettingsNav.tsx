import { type LucideIcon, RefreshCw, Server, Settings2, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

export const row =
  'flex h-10 w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 text-left text-sm text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink';

export function Item({
  page,
  current,
  icon: Icon,
  onGo,
  children,
}: {
  page: string;
  current: string;
  icon: LucideIcon;
  onGo: (page: string) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={page === current ? 'page' : undefined}
      onClick={() => onGo(page)}
      className={row}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

/** The pages of the settings, grouped by what they configure. */
export function SettingsNav({ page, onGo }: { page: string; onGo: (page: string) => void }) {
  return (
    <nav
      aria-label="Settings"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      <h2 className="flex h-7 items-center pl-2.5 text-xs font-normal text-muted">Application</h2>
      <Item page="general" current={page} icon={Settings2} onGo={onGo}>
        General
      </Item>
      <Item page="updates" current={page} icon={RefreshCw} onGo={onGo}>
        Updates
      </Item>
      <h2 className="mt-4 flex h-7 items-center pl-2.5 text-xs font-normal text-muted">
        Workspace
      </h2>
      <Item page="providers" current={page} icon={Sparkles} onGo={onGo}>
        Providers
      </Item>
      <Item page="machines" current={page} icon={Server} onGo={onGo}>
        Machines
      </Item>
    </nav>
  );
}
