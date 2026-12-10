import { LoaderCircle, Plus, Settings2 } from 'lucide-react';
import { memo } from 'react';
import type { WorkspaceAgent } from '../../hooks/useWorkspaceAgents';
import { useTurnActivityStore } from '../../stores/turnActivityStore';
import { AgentFace } from '../AgentFace';
import { SidebarGroup } from './SidebarGroup';
import { SidebarItem } from './SidebarItem';

interface UnavailableGateway {
  id: string;
  name: string;
  hasAgents: boolean;
  retry?: () => unknown;
}

interface AgentListProps {
  agents: WorkspaceAgent[];
  selected?: WorkspaceAgent;
  configuring: boolean;
  pending: boolean;
  unavailable: UnavailableGateway[];
  canCreate: boolean;
  onSelect: (agent: WorkspaceAgent) => void;
  onConfigure: (agent: WorkspaceAgent) => void;
  onCreate: () => void;
}

const actionClass =
  'grid size-7 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40';

export function AgentList({
  agents,
  selected,
  configuring,
  pending,
  unavailable,
  canCreate,
  onSelect,
  onConfigure,
  onCreate,
}: AgentListProps) {
  return (
    <nav
      aria-label="Agents"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      <SidebarGroup
        title="Agents"
        action={
          <button
            type="button"
            aria-label="New agent"
            title="New agent"
            disabled={!canCreate}
            onClick={onCreate}
            className={actionClass}
          >
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        }
      >
        {agents.map((agent) => (
          <AgentEntry
            key={`${agent.gatewayId}:${agent.id}`}
            agent={agent}
            selected={selected?.id === agent.id && selected.gatewayId === agent.gatewayId}
            configuring={configuring}
            onSelect={onSelect}
            onConfigure={onConfigure}
          />
        ))}
        {pending && agents.length === 0 ? (
          <span role="status" className="flex items-center gap-2 px-2.5 py-3 text-xs text-muted">
            <LoaderCircle size={13} aria-hidden="true" className="motion-safe:animate-spin" />
            Loading agents…
          </span>
        ) : null}
        {unavailable.map(({ id, name, hasAgents, retry }) => (
          <div
            key={id}
            className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs text-muted"
          >
            <span>{hasAgents ? `${name} is offline` : `${name} is unavailable`}</span>
            {retry ? (
              <button
                type="button"
                className="shrink-0 rounded text-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => void retry()}
              >
                Retry
              </button>
            ) : null}
          </div>
        ))}
      </SidebarGroup>
      <SidebarGroup
        title="Groups"
        className="pt-2"
        action={
          <button
            type="button"
            aria-label="New group"
            title="Groups are unavailable"
            disabled
            className={actionClass}
          >
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        }
      >
        {null}
      </SidebarGroup>
    </nav>
  );
}

const AgentEntry = memo(function AgentEntry({
  agent,
  selected,
  configuring,
  onSelect,
  onConfigure,
}: {
  agent: WorkspaceAgent;
  selected: boolean;
  configuring: boolean;
  onSelect: (agent: WorkspaceAgent) => void;
  onConfigure: (agent: WorkspaceAgent) => void;
}) {
  const working = useTurnActivityStore(({ active }) => {
    for (const turn of active.values()) {
      if (turn.gatewayId === agent.gatewayId && turn.agentId === agent.id) return true;
    }
    return false;
  });

  return (
    <div className="group/agent relative rounded-xl transition-colors hover:bg-glass-hover has-aria-[current=page]:bg-glass-press">
      <SidebarItem
        current={selected && !configuring}
        title={`${agent.name} · ${agent.gatewayName}`}
        onClick={() => onSelect(agent)}
        className={`flex min-h-12 w-full min-w-0 items-center gap-2.5 rounded-xl px-2 text-left text-sm transition-colors group-hover/agent:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${selected ? 'text-ink' : 'text-muted'}`}
      >
        <AgentFace agent={agent} mood={working ? 'thinking' : 'idle'} className="size-7 text-xs" />
        <span className="grid min-w-0 flex-1 grid-cols-1 group-focus-within/agent:pr-8 group-hover/agent:pr-8 pointer-coarse:pr-8">
          <span className="truncate">{agent.name}</span>
          {working ? <span className="truncate text-xs text-muted">Working…</span> : null}
        </span>
      </SidebarItem>
      <button
        type="button"
        aria-label={`Settings of ${agent.name}`}
        title="Settings"
        aria-current={selected && configuring ? 'page' : undefined}
        onClick={() => onConfigure(agent)}
        className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted opacity-0 transition-[opacity,background-color,color] group-focus-within/agent:opacity-100 group-hover/agent:opacity-100 hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-[current=page]:text-ink aria-[current=page]:opacity-100 pointer-coarse:opacity-100"
      >
        <Settings2 size={15} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
});
