import { useCallback } from 'react';
import type { AgentSection } from '../../lib/workspace/places';
import { useOverlaySelection } from '../useOverlaySelection';
import type { WorkspaceAgent, WorkspaceGateway } from '../workspace/useWorkspaceAgents';

export type AgentAction = 'edit' | 'customize' | 'delete';
export type RequestAgentAction = (
  agent: WorkspaceAgent,
  action: AgentAction | AgentSection,
) => void;

export function useAgentActions(gateways: readonly WorkspaceGateway[]) {
  const {
    selection: request,
    open: showing,
    show,
    close,
    onExitComplete,
  } = useOverlaySelection<{
    action: AgentAction;
    agent: WorkspaceAgent;
  }>();
  const agent = request
    ? gateways
        .find(({ connection }) => connection.id === request.agent.gatewayId)
        ?.agents.find(({ id }) => id === request.agent.id)
    : undefined;

  const open = useCallback(
    (agent: WorkspaceAgent, action: AgentAction) => show({ action, agent }),
    [show],
  );

  // Keep the requested name in the dialog as it exits after a rename or deletion.
  const active = request
    ? { ...request, open: showing && agent?.name === request.agent.name }
    : null;
  return { active, open, close, finishClosing: onExitComplete };
}
