import type { GatewayMode } from '@jian/protocol';
import {
  ArrowLeft,
  BookOpen,
  type LucideIcon,
  Plug,
  Server,
  Settings2,
  Sparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';

const row =
  'flex h-10 w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 text-left text-sm text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink';

function Item({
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

/** The pages of the settings, where the agents were. */
export function SettingsNav({
  mode,
  page,
  onGo,
  onBack,
}: {
  mode: GatewayMode;
  page: string;
  onGo: (page: string) => void;
  onBack: () => void;
}) {
  return (
    <nav
      aria-label="Settings"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-1 overflow-y-auto overscroll-none px-2 pb-2 select-none [--under-toolbar:0.5rem]"
    >
      <button type="button" onClick={onBack} className={`${row} mb-3`}>
        <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        Back
      </button>
      <Item page="general" current={page} icon={Settings2} onGo={onGo}>
        General
      </Item>
      <Item page="providers" current={page} icon={Sparkles} onGo={onGo}>
        Providers
      </Item>
      <Item page="skills" current={page} icon={BookOpen} onGo={onGo}>
        Skills
      </Item>
      <Item page="mcp" current={page} icon={Plug} onGo={onGo}>
        MCP
      </Item>
      {/* No machine connects to the gateway of somebody's own computer. */}
      {mode === 'server' ? (
        <Item page="machines" current={page} icon={Server} onGo={onGo}>
          Machines
        </Item>
      ) : null}
    </nav>
  );
}
