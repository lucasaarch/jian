import type { AgentSummary } from '@jian/protocol';
import { useNavigation } from '../hooks/useNavigation';
import { useActivity, useLiveThreads, useLooking } from '../hooks/useThreads';
import { CompactAtField } from './CompactAtField';
import { AgentHome } from './chat/AgentHome';
import { HistoryButtons } from './shell/HistoryButtons';
import { Shell } from './shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';
import { AgentList } from './sidebar/AgentList';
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
  // An agent is its home; an agent and a conversation, that one of its work.
  const [agentId, openThreadId] = navigation.place.split('/');
  const selected = agents.find(({ id }) => id === agentId) ?? agents[0];
  const open = useActivity(gatewayUrl)?.threads.find(({ id }) => id === openThreadId);
  useLooking(gatewayUrl, selected?.id, openThreadId);

  return (
    <Shell entering={entering}>
      <Sidebar>
        <AgentList
          gatewayUrl={gatewayUrl}
          agents={agents}
          selectedId={selected?.id}
          openThreadId={openThreadId}
          onSelect={(id, threadId) => navigation.go(threadId ? `${id}/${threadId}` : id)}
        />
      </Sidebar>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      {selected ? (
        <>
          <ToolbarItem placement="principal">
            <span className="pointer-events-none truncate text-[13px] text-muted">
              {openThreadId ? `${selected.name} › ${open?.title || 'Untitled'}` : selected.name}
            </span>
          </ToolbarItem>
          <Inspector>
            <AgentDetails key={selected.id} gatewayUrl={gatewayUrl} agent={selected} />
          </Inspector>
          <AgentHome
            gatewayUrl={gatewayUrl}
            agent={selected}
            threadId={openThreadId}
            entering={entering}
            onOpenThread={(id) => navigation.go(`${selected.id}/${id}`)}
          />
        </>
      ) : null}
    </Shell>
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
