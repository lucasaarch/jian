import { Globe, Plus, X } from 'lucide-react';
import { mac } from '../../lib/window/platform';
import { useShell } from '../shell/shellContext';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ConversationLinks } from '../sidebar/ConversationLinks';
import { ToolbarButton } from '../ui/ToolbarButton';

interface ConversationInspectorProps {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  onOpen: (conversationId: string | null) => void;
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
        {inspector.shown ? (
          <div className="under-toolbar flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overscroll-none px-2 pb-2">
            <ConversationLinks {...props} />
          </div>
        ) : null}
      </Inspector>
    </>
  );
}
