import { LoaderCircle, Plus } from 'lucide-react';
import { useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import type { RequestAgentAction } from '../../hooks/agents/useAgentActions';
import { useAgentOrder } from '../../hooks/agents/useAgentOrder';
import { useExpandedAgents } from '../../hooks/workspace/useExpandedAgents';
import type { WorkspaceAgent, WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import { GatewayStatus } from '../ui/GatewayStatus';
import { AgentEntry } from './AgentEntry';
import { SidebarGroup } from './SidebarGroup';
import { SidebarReorderItem } from './SidebarReorderItem';

function AgentListStatus({ gateway }: { gateway: WorkspaceGateway }) {
  const { status, pending, retry, agents } = gateway;
  if (retry) {
    return (
      <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs text-muted">
        <span>Could not load agents.</span>
        <button
          type="button"
          className="shrink-0 rounded text-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => void retry()}
        >
          Retry
        </button>
      </div>
    );
  }
  if (pending && agents.length === 0) {
    return (
      <span role="status" className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted">
        <LoaderCircle size={13} aria-hidden="true" className="motion-safe:animate-spin" />
        Loading agents…
      </span>
    );
  }
  if (agents.length === 0 && gateway.canCreate) {
    return <p className="px-2.5 py-2 text-xs text-muted">No agents yet.</p>;
  }
  if (agents.length === 0 && status === 'offline') {
    return <p className="px-2.5 py-2 text-xs text-muted">No cached agents.</p>;
  }
  return null;
}

export function GatewayAgentGroup({
  gateway,
  selectedId,
  conversationId,
  onOpenThread,
  onSelect,
  onNewChat,
  onAction,
  onCreate,
}: {
  gateway: WorkspaceGateway;
  selectedId?: string;
  conversationId: string | null;
  onOpenThread: (gatewayId: string, agentId: string, conversationId: string) => void;
  onSelect: (agent: WorkspaceAgent) => void;
  onNewChat: (agent: WorkspaceAgent) => void;
  onAction: RequestAgentAction;
  onCreate: (gateway: GatewayConnection) => void;
}) {
  const [open, setOpen] = useState(true);
  const { connection, status, canCreate, agents } = gateway;
  const { expanded, toggle } = useExpandedAgents(connection.id);
  const rows = useAgentOrder(connection.id, agents);
  const orderKey = JSON.stringify(rows.map(({ agent }) => agent.id));
  const title = connection.kind === 'local' ? 'This device' : connection.name;

  return (
    <SidebarGroup
      title={title}
      collapsible
      open={open}
      onOpenChange={setOpen}
      status={<GatewayStatus status={status} />}
      action={{
        icon: Plus,
        label: `New agent on ${title}`,
        tooltip: canCreate ? 'New agent' : `New agents are unavailable on ${title}`,
        disabled: !canCreate,
        onClick: () => onCreate(connection),
      }}
    >
      {rows.map(({ agent, order }) => (
        <SidebarReorderItem key={agent.id} orderKey={orderKey}>
          <AgentEntry
            agent={agent}
            order={order}
            selected={selectedId === agent.id}
            expanded={expanded.has(agent.id)}
            conversationId={selectedId === agent.id ? conversationId : null}
            onToggle={toggle}
            onOpenThread={onOpenThread}
            onSelect={onSelect}
            onNewChat={onNewChat}
            onAction={onAction}
          />
        </SidebarReorderItem>
      ))}
      <AgentListStatus gateway={gateway} />
    </SidebarGroup>
  );
}
