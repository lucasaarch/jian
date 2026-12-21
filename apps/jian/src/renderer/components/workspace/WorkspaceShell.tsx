import { AnimatePresence, LayoutGroup, useIsPresent } from 'motion/react';
import type { GatewayConnection } from '../../../shared/desktop';
import { useWorkspaceCreation } from '../../hooks/workspace/useWorkspaceCreation';
import {
  useWorkspaceShell,
  type WorkspaceShellModel,
} from '../../hooks/workspace/useWorkspaceShell';
import { AgentArrival } from '../creation/AgentArrival';
import { NewAgent } from '../creation/NewAgent';
import {
  useWorkspacePalettes,
  WorkspacePalettes,
  WorkspaceSearchButton,
} from '../palettes/WorkspacePalettes';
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
  const { writableGateways, openAgent } = model;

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
            <WorkspaceFrame model={model} entering={phase.entering} onCreate={start} />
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
  onCreate: (gateway: GatewayConnection) => void;
}) {
  const present = useIsPresent();
  const palette = useWorkspacePalettes();
  const { navigation, selected, pageView, agentList, writableGateways, conversationId } = model;
  const { back, forward, canBack, canForward } = navigation;
  const preferredGateway =
    writableGateways.find(({ id }) => id === selected?.gatewayId) ?? writableGateways[0];
  const selectedGateway = model.agentList.gateways.find(
    ({ connection }) => connection.id === selected?.gatewayId,
  )?.connection;

  return (
    <Shell
      entering={entering}
      closing={!present}
      contentVeil={!selected && navigation.place.kind !== 'settings'}
      contentGlass={navigation.place.kind !== 'agents' && navigation.place.kind !== 'agent'}
      sidebarAction={<WorkspaceSearchButton palette={palette} />}
    >
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      <WorkspaceSidebar
        navigation={navigation}
        agentList={{ ...agentList, onCreate }}
        newChat={model.newChat}
      />
      <WorkspacePalettes
        palette={palette}
        model={model}
        createAgent={preferredGateway ? () => onCreate(preferredGateway) : undefined}
      />
      {selected && (navigation.place.kind === 'agent' || navigation.place.kind === 'agents') ? (
        <ConversationInspector
          gatewayId={selected.gatewayId}
          agentId={selected.id}
          conversationId={conversationId}
          adoptDraft={Boolean(navigation.continuedFrom)}
          shareBaseUrl={selectedGateway?.kind === 'remote' ? selectedGateway.url : undefined}
        />
      ) : null}
      <WorkspacePages view={pageView}>
        <HistoryGestures back={back} forward={forward} canBack={canBack} canForward={canForward}>
          <WorkspaceContent
            model={model}
            onCreate={preferredGateway ? () => onCreate(preferredGateway) : undefined}
          />
        </HistoryGestures>
      </WorkspacePages>
    </Shell>
  );
}
