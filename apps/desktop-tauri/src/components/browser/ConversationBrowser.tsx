import type { AgentSummary } from '@jian/protocol';
import { Globe } from 'lucide-react';
import { useTauri } from '../../hooks/useTauri';
import { useHome } from '../../hooks/useThreads';
import { mac } from '../../lib/platform';
import { useShellStore } from '../../stores/shellStore';
import { Inspector, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import { BrowserColumn } from './BrowserColumn';

/** The browser of the conversation in front of the person, and the button that opens it. */
export function ConversationBrowser({
  gatewayUrl,
  agent,
  threadId,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  /** The conversation's, unless it is the agent's home. */
  threadId: string | undefined;
}) {
  const { platform } = useTauri();
  const home = useHome(gatewayUrl, agent.id);
  const open = useShellStore((store) => store.inspectorOpen);
  const set = (inspectorOpen: boolean) => useShellStore.getState().set({ inspectorOpen });
  const thread = threadId ?? home.data?.id;
  // The others have no page to show yet.
  if (platform !== 'macos' || !thread) return null;

  return (
    <>
      <ToolbarItem>
        <ToolbarButton
          icon={Globe}
          label={open ? 'Hide browser' : 'Show browser'}
          shortcut={mac ? '⇧⌘B' : 'Ctrl+Shift+B'}
          expanded={open}
          onClick={() => set(!open)}
        />
      </ToolbarItem>
      <Inspector>
        <BrowserColumn
          conversation={`${agent.id}/${thread}`}
          agentName={agent.name}
          open={open}
          onClose={() => set(false)}
        />
      </Inspector>
    </>
  );
}
