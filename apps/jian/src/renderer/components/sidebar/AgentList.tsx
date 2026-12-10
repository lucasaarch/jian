import { Plus } from 'lucide-react';
import type { GatewayConnection } from '../../../shared/desktop';
import type { WorkspaceAgent, WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import { GatewayAgentGroup } from './GatewayAgentGroup';
import { SidebarGroup } from './SidebarGroup';
import { SidebarNav } from './SidebarNav';

interface AgentListProps {
  gateways: WorkspaceGateway[];
  selected?: WorkspaceAgent;
  configuring: boolean;
  conversationId: string | null;
  onOpenThread: (gatewayId: string, agentId: string, conversationId: string) => void;
  onSelect: (agent: WorkspaceAgent) => void;
  onCreate: (gateway: GatewayConnection) => void;
}

export function AgentList({
  gateways,
  selected,
  configuring,
  conversationId,
  onOpenThread,
  onSelect,
  onCreate,
}: AgentListProps) {
  return (
    <SidebarNav label="Agents">
      <SidebarGroup title="Agents">
        <div className="grid min-w-0 grid-cols-1 gap-2">
          {gateways.map((gateway) => (
            <GatewayAgentGroup
              key={gateway.connection.id}
              gateway={gateway}
              selectedId={selected?.gatewayId === gateway.connection.id ? selected.id : undefined}
              configuring={configuring}
              conversationId={selected?.gatewayId === gateway.connection.id ? conversationId : null}
              onOpenThread={onOpenThread}
              onSelect={onSelect}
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
    </SidebarNav>
  );
}
