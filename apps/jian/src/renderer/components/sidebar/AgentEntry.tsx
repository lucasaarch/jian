import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Pin, Plus } from 'lucide-react';
import { useInView } from 'motion/react';
import { memo, useId, useRef } from 'react';
import type { RequestAgentAction } from '../../hooks/agents/useAgentActions';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { toolProgress } from '../../lib/chat/activity';
import { conversationsQuery } from '../../queries/conversations';
import { useTurnActivityStore } from '../../stores/turnActivityStore';
import { AgentFace } from '../avatar/AgentFace';
import { Disclosure } from '../ui/Disclosure';
import { ShinyText } from '../ui/ShinyText';
import { ToolbarButton } from '../ui/ToolbarButton';
import { type AgentMenuOrder, AgentRowMenu } from './AgentRowMenu';
import { ConversationLinks } from './ConversationLinks';
import { SidebarItem } from './SidebarItem';

export const AgentEntry = memo(function AgentEntry({
  agent,
  selected,
  expanded,
  conversationId,
  onToggle,
  onOpenThread,
  onSelect,
  onNewChat,
  onAction,
  order,
}: {
  agent: WorkspaceAgent;
  selected: boolean;
  expanded: boolean;
  conversationId: string | null;
  onToggle: (agentId: string) => void;
  onOpenThread: (gatewayId: string, agentId: string, conversationId: string) => void;
  onSelect: (agent: WorkspaceAgent) => void;
  onNewChat: (agent: WorkspaceAgent) => void;
  onAction: RequestAgentAction;
  order: AgentMenuOrder;
}) {
  const threadListId = useId();
  const { data: threads } = useQuery({
    ...conversationsQuery(agent.gatewayId, agent.id),
    enabled: selected || expanded,
    refetchInterval: 5000,
  });
  const runningStatus = useTurnActivityStore(({ active }) => {
    const running = new Map<string, string>();
    for (const thread of threads ?? []) {
      if (thread.status === 'running' && !thread.archived)
        running.set(thread.id, thread.activeTool ? toolProgress(thread.activeTool) : 'Working');
    }
    for (const [key, turn] of active) {
      if (turn.gatewayId !== agent.gatewayId || turn.agentId !== agent.id) continue;
      running.set(turn.conversationId ?? key, turn.status);
    }
    return running.size > 1 ? `${running.size} threads running` : running.values().next().value;
  });

  return (
    <div
      data-selected={selected || undefined}
      className="group/card min-w-0 rounded-panel transition-colors hover:bg-agent-hover data-selected:bg-agent-active"
    >
      <AgentRowMenu
        name={agent.name}
        selected={selected}
        order={order}
        onAction={(action) => onAction(agent, action)}
      >
        {(menuButton) => (
          <>
            <SidebarItem
              current={selected && (!expanded || !conversationId)}
              withBackground={false}
              aria-description={order.pinned ? 'Pinned' : undefined}
              title={`${agent.name} · ${agent.gatewayName}`}
              onClick={(event) => {
                // Selecting the active agent keeps its open thread when a double click folds the list.
                if (event.detail < 2 && (!selected || !conversationId)) onSelect(agent);
              }}
              onDoubleClick={() => onToggle(agent.id)}
              className="min-h-10 px-2 group-hover/agent:text-ink group-data-selected/agent:text-ink"
            >
              <SidebarAgentFace agent={agent} working={Boolean(runningStatus)} />
              <span className="grid min-w-0 flex-1 grid-cols-1 pr-8 group-hover/agent:pr-24">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate leading-4">{agent.name}</span>
                  {order.pinned ? (
                    <Pin size={12} className="shrink-0 text-muted" aria-hidden="true" />
                  ) : null}
                </span>
                {runningStatus ? (
                  <span className="truncate text-[10px] leading-3 text-muted" title={runningStatus}>
                    <ShinyText
                      text={runningStatus}
                      direction="right"
                      className="max-w-full truncate align-bottom"
                    />
                  </span>
                ) : null}
              </span>
            </SidebarItem>
            <div className="pointer-events-none absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-0.5">
              <span className="pointer-events-none invisible flex gap-0.5 opacity-0 group-hover/agent:pointer-events-auto group-hover/agent:visible group-hover/agent:opacity-100 motion-safe:transition-[opacity,visibility]">
                {menuButton}
                <ToolbarButton
                  icon={Plus}
                  label={`New chat with ${agent.name}`}
                  tooltip="New chat"
                  onClick={() => onNewChat(agent)}
                />
              </span>
              <span
                className={`motion-safe:transition-[opacity,transform] ${selected ? 'pointer-events-auto' : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-has-[:focus-visible]/card:pointer-events-auto group-has-[:focus-visible]/card:opacity-100'} ${expanded ? 'rotate-90' : ''}`}
              >
                <ToolbarButton
                  icon={ChevronRight}
                  label={`Threads for ${agent.name}`}
                  tooltip={expanded ? 'Collapse threads' : 'Expand threads'}
                  expanded={expanded}
                  aria-controls={threadListId}
                  onClick={() => onToggle(agent.id)}
                />
              </span>
            </div>
          </>
        )}
      </AgentRowMenu>
      <Disclosure id={threadListId} open={expanded}>
        <div className="grid min-w-0 grid-cols-1 gap-px px-1.5 pb-1.5">
          <ConversationLinks
            gatewayId={agent.gatewayId}
            agentId={agent.id}
            conversationId={selected ? conversationId : null}
            onOpen={(id) => onOpenThread(agent.gatewayId, agent.id, id)}
            showDates
            compact
          />
        </div>
      </Disclosure>
    </div>
  );
});

function SidebarAgentFace({ agent, working }: { agent: WorkspaceAgent; working: boolean }) {
  const face = useRef<HTMLSpanElement>(null);
  const visible = useInView(face);

  return (
    <AgentFace
      ref={face}
      agent={agent}
      live={visible}
      mood={working ? 'thinking' : 'idle'}
      className="size-7 text-xs"
    />
  );
}
