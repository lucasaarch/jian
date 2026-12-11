import { useCallback, useMemo } from 'react';
import { useWorkspaceStore } from '../../stores/workspaceStore';

/** Keep each agent's disclosure state in its gateway's local workspace preferences. */
export function useExpandedAgents(gatewayId: string) {
  const preferences = useWorkspaceStore((state) => state.preferences[gatewayId]);
  const expanded = useMemo(
    () =>
      new Set(
        Object.entries(preferences ?? {})
          .filter(([, agent]) => agent.expanded)
          .map(([id]) => id),
      ),
    [preferences],
  );
  const toggle = useCallback(
    (id: string) => {
      useWorkspaceStore.getState().toggleAgentThreads(gatewayId, id);
    },
    [gatewayId],
  );
  return { expanded, toggle };
}
