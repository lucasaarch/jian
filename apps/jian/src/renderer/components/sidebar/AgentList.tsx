import { Plus } from 'lucide-react';
import { useCallback } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { type RequestAgentAction, useAgentActions } from '../../hooks/agents/useAgentActions';
import type { WorkspaceAgent, WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import type { AgentSection } from '../../lib/workspace/places';
import { AgentActionDialog } from './AgentActionDialog';
import { GatewayAgentGroup } from './GatewayAgentGroup';
import { SidebarGroup } from './SidebarGroup';
import { SidebarNav } from './SidebarNav';

interface AgentListProps {
  gateways: WorkspaceGateway[];
  selected?: WorkspaceAgent;
  conversationId: string | null;
  onOpenThread: (gatewayId: string, agentId: string, conversationId: string) => void;
  onOpenPage: (agent: WorkspaceAgent, section: AgentSection) => void;
  onSelect: (agent: WorkspaceAgent) => void;
  onNewChat: (agent: WorkspaceAgent) => void;
  onCreate: (gateway: GatewayConnection) => void;
}

export function AgentList({
  gateways,
  selected,
  conversationId,
  onOpenThread,
  onOpenPage,
  onSelect,
  onNewChat,
  onCreate,
}: AgentListProps) {
  const { active, open, close, finishClosing } = useAgentActions(gateways);
  const onAction = useCallback<RequestAgentAction>(
    (agent, action) => {
      if (action === 'defaults' || action === 'memories' || action === 'skills')
        onOpenPage(agent, action);
      else open(agent, action);
    },
    [onOpenPage, open],
  );

  return (
    <SidebarNav label="Agents">
      <SidebarGroup title="Agents">
        <div className="grid min-w-0 grid-cols-1 gap-2">
          {gateways.map((gateway) => (
            <GatewayAgentGroup
              key={gateway.connection.id}
              gateway={gateway}
              selectedId={selected?.gatewayId === gateway.connection.id ? selected.id : undefined}
              conversationId={selected?.gatewayId === gateway.connection.id ? conversationId : null}
              onOpenThread={onOpenThread}
              onSelect={onSelect}
              onNewChat={onNewChat}
              onAction={onAction}
              onCreate={onCreate}
            />
          ))}
        </div>
      </SidebarGroup>
      <SidebarGroup
        title="Groups"
        className="pt-2"
        action={{
          icon: Plus,
          label: 'New group',
          tooltip: 'Groups are unavailable',
          disabled: true,
        }}
      >
        {null}
      </SidebarGroup>
      {active ? (
        <AgentActionDialog
          key={JSON.stringify([active.action, active.agent.gatewayId, active.agent.id])}
          action={active.action}
          agent={active.agent}
          open={active.open}
          onClose={close}
          onExitComplete={finishClosing}
        />
      ) : null}
    </SidebarNav>
  );
}
