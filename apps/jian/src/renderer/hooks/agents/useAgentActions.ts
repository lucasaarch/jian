import { useCallback, useState } from 'react';
import type { WorkspaceAgent, WorkspaceGateway } from '../workspace/useWorkspaceAgents';

export type AgentAction = 'edit' | 'customize' | 'delete';
export type RequestAgentAction = (agent: WorkspaceAgent, action: AgentAction) => void;

export function useAgentActions(gateways: readonly WorkspaceGateway[]) {
  const [request, setRequest] = useState<{
    action: AgentAction;
    agent: WorkspaceAgent;
    open: boolean;
  } | null>(null);
  const agent = request
    ? gateways
        .find(({ connection }) => connection.id === request.agent.gatewayId)
        ?.agents.find(({ id }) => id === request.agent.id)
    : undefined;

  const open = useCallback<RequestAgentAction>((agent, action) => {
    setRequest({ action, agent, open: true });
  }, []);
  const close = useCallback(() => {
    setRequest((current) => (current?.open ? { ...current, open: false } : current));
  }, []);
  const finishClosing = useCallback(() => {
    setRequest((current) => (current === request ? null : current));
  }, [request]);

  // Keep the requested name in the dialog as it exits after a rename or deletion.
  const active = request
    ? { ...request, open: request.open && agent?.name === request.agent.name }
    : null;
  return { active, open, close, finishClosing };
}
