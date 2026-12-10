import { useQuery } from '@tanstack/react-query';
import { Globe, Plus, X } from 'lucide-react';
import { mac } from '../../lib/window/platform';
import { conversationsQuery } from '../../queries/conversations';
import { useShell } from '../shell/shellContext';
import { Inspector, ToolbarItem } from '../shell/slots';
import { SidebarItem } from '../sidebar/SidebarItem';
import { ToolbarButton } from '../ui/ToolbarButton';

interface ConversationInspectorProps {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  onOpen: (conversationId: string | null) => void;
}

function ConversationList({
  gatewayId,
  agentId,
  conversationId,
  onOpen,
}: ConversationInspectorProps) {
  const { data, isLoading, isError, refetch } = useQuery(conversationsQuery(gatewayId, agentId));

  return (
    <div className="under-toolbar flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overscroll-none px-2 pb-2">
      {data?.map(({ id, title }) => (
        <SidebarItem key={id} current={conversationId === id} onClick={() => onOpen(id)}>
          <span className="truncate">{title || 'Untitled'}</span>
        </SidebarItem>
      ))}
      {isLoading ? (
        <p role="status" className="px-2 py-3 text-sm text-muted">
          Loading conversations…
        </p>
      ) : null}
      {isError ? (
        <button
          type="button"
          className="rounded-lg px-2 py-3 text-left text-sm text-muted hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => void refetch()}
        >
          Could not load conversations. Retry
        </button>
      ) : null}
      {data?.length === 0 && !isError ? (
        <p className="px-2 py-3 text-sm text-muted">No conversations yet.</p>
      ) : null}
    </div>
  );
}

export function ConversationInspector(props: ConversationInspectorProps) {
  const { inspector } = useShell();

  return (
    <>
      <ToolbarItem placement="end">
        <ToolbarButton
          icon={Globe}
          label={inspector.shown ? 'Hide inspector' : 'Show inspector'}
          shortcut={mac ? '⇧⌘B' : 'Ctrl+Shift+B'}
          expanded={inspector.shown}
          pressed={inspector.shown}
          onClick={inspector.toggle}
        />
      </ToolbarItem>
      <Inspector>
        <ToolbarItem placement="start">
          <span className="truncate px-2 text-[13px] text-muted">Conversations</span>
        </ToolbarItem>
        <ToolbarItem placement="end">
          <ToolbarButton icon={Plus} label="New conversation" onClick={() => props.onOpen(null)} />
          <ToolbarButton icon={X} label="Close inspector" onClick={inspector.toggle} />
        </ToolbarItem>
        {inspector.shown ? <ConversationList {...props} /> : null}
      </Inspector>
    </>
  );
}
