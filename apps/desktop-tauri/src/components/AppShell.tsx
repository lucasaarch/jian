import type { AgentSummary } from '@jian/protocol';
import { useNavigation } from '../hooks/useNavigation';
import { useActivity, useLiveThreads, useLooking } from '../hooks/useThreads';

import { AgentHome } from './chat/AgentHome';
import { AgentInspector } from './inspector/AgentInspector';
import { HistoryButtons } from './shell/HistoryButtons';
import { Shell } from './shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';
import { AgentList } from './sidebar/AgentList';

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
  const openThread = (id: string) => navigation.go(`${selected?.id}/${id}`);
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
            <AgentInspector
              key={selected.id}
              gatewayUrl={gatewayUrl}
              agent={selected}
              threadId={openThreadId}
              onOpenThread={openThread}
            />
          </Inspector>
          <AgentHome
            gatewayUrl={gatewayUrl}
            agent={selected}
            threadId={openThreadId}
            entering={entering}
            onOpenThread={openThread}
          />
        </>
      ) : null}
    </Shell>
  );
}
