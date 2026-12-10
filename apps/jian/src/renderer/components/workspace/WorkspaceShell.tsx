import { AnimatePresence, LayoutGroup } from 'motion/react';
import { useCallback } from 'react';
import { useWorkspaceCreation } from '../../hooks/workspace/useWorkspaceCreation';
import {
  useWorkspaceShell,
  type WorkspaceShellModel,
} from '../../hooks/workspace/useWorkspaceShell';
import { AgentArrival } from '../creation/AgentArrival';
import { NewAgent } from '../creation/NewAgent';
import { HistoryButtons } from '../shell/HistoryButtons';
import { HistoryGestures } from '../shell/HistoryGestures';
import { Shell } from '../shell/Shell';
import { ToolbarItem } from '../shell/slots';
import { ConversationInspector } from './ConversationInspector';
import { WorkspaceContent } from './WorkspaceContent';
import { WorkspacePages } from './WorkspacePages';
import { WorkspaceScene } from './WorkspaceScene';
import { WorkspaceSidebar } from './WorkspaceSidebar';

export function WorkspaceShell() {
  const creation = useWorkspaceCreation();
  const { act, phase, start } = creation;
  const model = useWorkspaceShell(phase.name === 'shell');
  const { writableGateways, selected, openAgent } = model;
  const preferredGateway =
    writableGateways.find(({ id }) => id === selected?.gatewayId) ?? writableGateways[0];
  const onCreate = useCallback(() => {
    if (preferredGateway) start(preferredGateway);
  }, [preferredGateway, start]);

  return (
    <AnimatePresence initial={false}>
      <WorkspaceScene key={`${act}:${phase.name}`} bare={phase.name === 'shell'}>
        <LayoutGroup id={String(act)}>
          {phase.name === 'creating' ? (
            <NewAgent
              gateways={writableGateways}
              initialGateway={phase.gateway}
              onCancel={creation.cancel}
              onComplete={creation.arrive}
            />
          ) : phase.name === 'arrival' ? (
            <AgentArrival
              agent={phase.agent}
              onDone={() => {
                openAgent(phase.gatewayId, phase.agent.id);
                creation.finish();
              }}
            />
          ) : (
            <WorkspaceFrame model={model} entering={phase.entering} onCreate={onCreate} />
          )}
        </LayoutGroup>
      </WorkspaceScene>
    </AnimatePresence>
  );
}

function WorkspaceFrame({
  model,
  entering,
  onCreate,
}: {
  model: WorkspaceShellModel;
  entering: boolean;
  onCreate: () => void;
}) {
  const {
    navigation,
    selected,
    configuring,
    title,
    view,
    agentList,
    conversationId,
    openConversation,
  } = model;
  const { back, forward, canBack, canForward } = navigation;

  return (
    <Shell entering={entering}>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      <WorkspaceSidebar navigation={navigation} agentList={{ ...agentList, onCreate }} />
      <ToolbarItem placement="principal">
        <span
          key={title}
          className="pointer-events-none animate-[preview-in_240ms_ease-out] truncate text-[13px] text-muted motion-reduce:animate-none"
        >
          {title}
        </span>
      </ToolbarItem>
      {selected && !configuring ? (
        <ConversationInspector
          gatewayId={selected.gatewayId}
          agentId={selected.id}
          conversationId={conversationId}
          onOpen={openConversation}
        />
      ) : null}
      <WorkspacePages view={view}>
        <HistoryGestures back={back} forward={forward} canBack={canBack} canForward={canForward}>
          <WorkspaceContent model={model} onCreate={onCreate} />
        </HistoryGestures>
      </WorkspacePages>
    </Shell>
  );
}
