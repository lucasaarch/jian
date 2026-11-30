import type { AgentSummary } from '@jian/protocol';
import { useNavigation } from '../hooks/useNavigation';
import { useLiveThreads } from '../hooks/useThreads';
import { AgentFace } from './AgentFace';
import { CompactAtField } from './CompactAtField';
import { AgentHome } from './chat/AgentHome';
import { HistoryButtons } from './shell/HistoryButtons';
import { Shell } from './shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';
import { agentRoles } from './welcome/agentRoles';

export function AppShell({
  gatewayUrl,
  agents,
  initialAgentId,
  entering = false,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  initialAgentId?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
}) {
  useLiveThreads(gatewayUrl);
  const navigation = useNavigation(initialAgentId ?? agents[0]?.id ?? '');
  const selected = agents.find((agent) => agent.id === navigation.place) ?? agents[0];

  return (
    <Shell entering={entering}>
      <Sidebar>
        <AgentList agents={agents} selectedId={selected?.id} onSelect={navigation.go} />
      </Sidebar>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      {selected ? (
        <>
          <ToolbarItem placement="principal">
            <span className="pointer-events-none truncate text-[13px] text-muted">
              {selected.name}
            </span>
          </ToolbarItem>
          <Inspector>
            <AgentDetails key={selected.id} gatewayUrl={gatewayUrl} agent={selected} />
          </Inspector>
          <AgentHome gatewayUrl={gatewayUrl} agent={selected} entering={entering} />
        </>
      ) : null}
    </Shell>
  );
}

function AgentList({
  agents,
  selectedId,
  onSelect,
}: {
  agents: AgentSummary[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <nav
      aria-label="Agents"
      className="grid flex-1 content-start gap-0.5 overflow-y-auto overscroll-none p-2 select-none"
    >
      {agents.map((agent) => (
        <button
          key={agent.id}
          type="button"
          aria-current={agent.id === selectedId ? 'page' : undefined}
          onClick={() => onSelect(agent.id)}
          className="flex items-center gap-2.5 rounded-xl p-2 text-left text-sm text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink"
        >
          <AgentFace agent={agent} className="size-7 text-xs" />
          <span className="min-w-0 truncate">{agent.name}</span>
        </button>
      ))}
    </nav>
  );
}

function AgentDetails({ gatewayUrl, agent }: { gatewayUrl: string; agent: AgentSummary }) {
  const role = agentRoles.find(({ id }) => id === agent.role);

  return (
    <>
      <ToolbarItem placement="start">
        <span className="pointer-events-none truncate text-[13px] text-muted">Details</span>
      </ToolbarItem>
      <dl className="grid flex-1 content-start gap-5 overflow-y-auto overscroll-none px-4 pt-1 pb-6 text-sm leading-relaxed [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:text-muted">
        <div>
          <dt>Description</dt>
          <dd>{agent.description || 'None yet.'}</dd>
        </div>
        {role ? (
          <div>
            <dt>Role</dt>
            <dd>{role.name}</dd>
          </div>
        ) : null}
        {agent.instructions ? (
          <div>
            <dt>Instructions</dt>
            <dd className="whitespace-pre-line [overflow-wrap:anywhere]">{agent.instructions}</dd>
          </div>
        ) : null}
      </dl>
      <div className="px-4 pb-5">
        <CompactAtField gatewayUrl={gatewayUrl} agent={agent} />
      </div>
    </>
  );
}
