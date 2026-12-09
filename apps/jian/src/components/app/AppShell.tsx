import type { AgentSummary } from '@jian/protocol';
import { ConversationBrowser } from '../browser/ConversationBrowser';
import { HistoryButtons } from '../shell/HistoryButtons';
import { HistoryGestures } from '../shell/HistoryGestures';
import { Pages } from '../shell/Pages';
import { Shell } from '../shell/Shell';
import { ToolbarItem } from '../shell/slots';
import { AppShellPage } from './AppShellPage';
import { AppShellSidebar } from './AppShellSidebar';
import { useAppShellModel } from './useAppShellModel';

export function AppShell({
  gatewayUrl,
  agents,
  initialPlace,
  entering = false,
  onCreateAgent,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  /** Where it opens: an agent, or one of the places that has. */
  initialPlace?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
  /** Making an agent takes the whole window. It is told where to come back to. */
  onCreateAgent: (place: string) => void;
}) {
  const model = useAppShellModel({ gatewayUrl, agents, initialPlace, onCreateAgent });
  const selected = model.route.kind === 'agent' ? model.route.agent : undefined;
  const showBrowser = model.route.kind === 'agent' && !model.route.configuring;

  return (
    <Shell entering={entering}>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={model.navigation} />
      </ToolbarItem>
      <AppShellSidebar model={model} />
      <ToolbarItem placement="principal">
        <span
          key={model.title}
          className="pointer-events-none animate-[preview-in_240ms_ease-out] truncate text-[13px] text-muted motion-reduce:animate-none"
        >
          {model.title}
        </span>
      </ToolbarItem>
      {selected && showBrowser ? (
        <ConversationBrowser
          gatewayUrl={gatewayUrl}
          agent={selected}
          threadId={model.route.kind === 'agent' ? model.route.threadId : undefined}
        />
      ) : null}
      <Pages place={model.place}>
        <HistoryGestures
          back={model.navigation.back}
          forward={model.navigation.forward}
          canBack={model.navigation.canBack}
          canForward={model.navigation.canForward}
        >
          <AppShellPage model={model} entering={entering} />
        </HistoryGestures>
      </Pages>
    </Shell>
  );
}
